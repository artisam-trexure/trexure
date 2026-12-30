import "server-only";

import { readFileSync } from "node:fs";
import path from "node:path";

import { rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

import { env } from "@/lib/env";
import { AppError } from "@/lib/http/problem";
import { PoolMerkleTree, POOL_TREE_CAPACITY } from "./tree";

/**
 * Rebuild the pool's Merkle tree off-chain by syncing every `deposit` event
 * since the contract's deploy ledger (P6, #65 — server-side of P5's demo sync).
 * The tree must reproduce the on-chain root for the withdraw path to verify.
 * Event sync is bounded by RPC retention; a production mirror would persist
 * leaves to a DB.
 */

type PoolDeploy = { poolContractId: string; deployLedger: number };

let _deploy: PoolDeploy | null = null;
function poolDeploy(): PoolDeploy {
  return (_deploy ??= JSON.parse(
    readFileSync(path.join(process.cwd(), "zk", "pool-deploy.json"), "utf8"),
  ) as PoolDeploy);
}

/** The deployed pool contract id (env override wins over the recorded deploy). */
export function poolContractId(): string {
  return env.POOL_CONTRACT_ID || poolDeploy().poolContractId;
}

const server = (): rpc.Server =>
  new rpc.Server(env.STELLAR_RPC_URL, { allowHttp: env.STELLAR_RPC_URL.startsWith("http://") });

/** How many deposits the contract holds: its own counter, which never expires. */
async function onchainDepositCount(srv: rpc.Server): Promise<number> {
  const entry = await srv.getContractData(poolContractId(), xdr.ScVal.scvLedgerKeyContractInstance());
  const storage = entry.val.contractData().val().instance().storage() ?? [];
  const next = storage.find((e) => {
    const key: unknown = scValToNative(e.key());
    return Array.isArray(key) && key[0] === "NextIndex";
  });
  if (!next) throw new Error("the pool contract has no NextIndex; is it initialized?");
  return Number(scValToNative(next.val()));
}

/**
 * Ordered deposit commitments (by leaf index) currently in the pool.
 *
 * Throws a 503 when the RPC no longer has every deposit event (it keeps about 7
 * days). A tree built from part of them has the wrong root: no claim would
 * verify, and a new deposit could be made that nobody can withdraw.
 */
export async function syncPoolLeaves(): Promise<bigint[]> {
  const srv = server();
  // Read before the scan, so a deposit made meanwhile cannot look like a missing one.
  const expected = await onchainDepositCount(srv);
  // Not getLatestLedger(): it also decodes the ledger header, which fails when the
  // network runs a newer protocol than the SDK knows. Only the number is needed.
  const latest = (await srv.getHealth()).latestLedger;
  // Clamp to the RPC retention window. The recorded deploy ledger only applies to the
  // recorded pool: POOL_CONTRACT_ID may point at an older one, with earlier deposits.
  const deploy = poolDeploy();
  const deployLedger = poolContractId() === deploy.poolContractId ? deploy.deployLedger : 0;
  const startLedger = Math.max(deployLedger, latest - 120_000);
  const filters = [
    {
      type: "contract" as const,
      contractIds: [poolContractId()],
      topics: [[xdr.ScVal.scvSymbol("deposit").toXDR("base64")]],
    },
  ];

  // The RPC bounds each getEvents scan to a fixed ledger window (~10k ledgers),
  // so a single call from startLedger stops short of `latest` once the pool has
  // been alive longer than that window — silently dropping recent deposits (and
  // breaking the withdraw path: the mirror root no longer matches on-chain). Page
  // forward by cursor until the scan reaches `latest`, collecting every event.
  type EventsReq = Parameters<typeof srv.getEvents>[0];
  const rows: { index: number; commitment: bigint }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const req = (cursor ? { filters, cursor, limit: 200 } : { startLedger, filters, limit: 200 }) as EventsReq;
    const res = await srv.getEvents(req);
    for (const e of res.events ?? []) {
      const [commitment, index] = scValToNative(
        (e as { value: unknown }).value as Parameters<typeof scValToNative>[0],
      ) as [Uint8Array, number, Uint8Array];
      rows.push({ index: Number(index), commitment: BigInt("0x" + Buffer.from(commitment).toString("hex")) });
    }
    cursor = (res as { cursor?: string }).cursor;
    if (!cursor) break;
    // The cursor's leading toid encodes the ledger scanned up to; stop at latest.
    const toid = cursor.split("-")[0] ?? "0";
    const scannedLedger = Number(BigInt(toid) >> 32n);
    if (scannedLedger >= latest) break;
  }

  // A deposit index is unique on-chain; dedup defensively in case a boundary
  // event repeats across pages, keeping leaves ordered by their tree index.
  const byIndex = new Map<number, bigint>();
  for (const r of rows) if (!byIndex.has(r.index)) byIndex.set(r.index, r.commitment);
  const leaves = [...byIndex.entries()].sort((a, b) => a[0] - b[0]);
  if (leaves.length < expected || leaves.some(([index], i) => index !== i)) {
    throw new AppError(
      503,
      "Shielded pool unavailable",
      `The pool holds ${expected} deposits, but the network's event history only has ${leaves.length} of them, so deposits and claims are paused. The pool must be redeployed or its deposits restored from a stored copy.`,
    );
  }
  return leaves.map(([, c]) => c);
}

/** Build the off-chain Merkle mirror + return the ordered leaves. */
export async function syncPoolTree(): Promise<{ tree: PoolMerkleTree; leaves: bigint[] }> {
  const leaves = await syncPoolLeaves();
  return { tree: PoolMerkleTree.from(leaves), leaves };
}

/**
 * Live capacity of the on-chain pool tree, derived from the synced `deposit`
 * leaves. `remaining` is how many more deposits fit before the contract starts
 * rejecting with `TreeFull` (Error #3). Read this BEFORE submitting a deposit so
 * a full pool surfaces a clear message instead of a raw HostError from the failed
 * simulation. Reflects settled on-chain state; within a rapid burst of deposits
 * the RPC event index can lag, so callers should size a whole batch up-front (see
 * `assertPoolCapacity`) rather than re-checking after each insert.
 */
export async function poolCapacity(): Promise<{ used: number; capacity: number; remaining: number }> {
  const used = (await syncPoolLeaves()).length;
  return { used, capacity: POOL_TREE_CAPACITY, remaining: Math.max(0, POOL_TREE_CAPACITY - used) };
}
