// Cross-check a self-hosted SPP bootnode against the public Stellar RPC (#270).
//
// The bootnode serves every event with ledger < tip − 5 days; the public RPC
// retains ~7 days. In the ~2-day overlap both must return the SAME events for
// the SPP pool contract. Any discrepancy means the archive is forging, missing
// or reordering history — exactly the trust risk of relying on someone else's
// bootnode, and the reason to run our own.
//
//   node scripts/spp-bootnode-verify.mjs [--ledgers 2000]
//   BOOTNODE_URL   default http://localhost:8080
//   RPC_URL        default https://soroban-testnet.stellar.org
//   POOL_ID        default the testnet native-XLM pool
import { config } from "dotenv";
config();

const BOOTNODE = process.env.BOOTNODE_URL ?? process.env.SPP_BOOTNODE_URL ?? "http://localhost:8080";
const RPC = process.env.RPC_URL ?? process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
// The bootnode serves exactly ONE filter: every contract of its compiled-in
// deployment (enabled pools + ASP membership + public-key registry), topics
// `**`. So we compare the whole set; keep this in sync with upstream
// deployments/testnet/deployments.json at the pinned commit in docker-compose.yml.
const CONTRACTS = (process.env.SPP_DEPLOYMENT_CONTRACTS ?? [
  "CD2W5LURL6GXAJTZVADMRVZPXIZTTPJH5TBMMQ5G4A6XPCMUJ2OHXZ4L", // native XLM pool
  "CBMRWHTPWJ73LAAPMZQ3Z3CIPD2N5NIBVTPQBG7I7ZEMMHWUHQLFNUVS", // EURC pool
  "CBND3Z65TUMIUEZJ733RF3BFQFLRRESLOWTE2JCXE7FICECCXOD6DJSR", // ASP membership
  "CBLPKFROCJVAD33GEYNIJJSTHTBGEXQSWIUMUJZ3BRB4AO5A7RY5Z7EA", // public-key registry
].join(",")).split(",");
// Default: (almost) the whole ~2-day overlap between the public RPC's ~7-day retention and the bootnode's 5-day cutoff.
const ledgersArg = process.argv.indexOf("--ledgers");
const LEDGERS = ledgersArg > 0 ? Number(process.argv[ledgersArg + 1]) : 40_000;
const LEDGER_SECONDS = 5;
const REDIRECT_DAYS = 5;

async function rpc(url, method, params) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw Object.assign(new Error(`${method} on ${url}: ${j.error.message}`), { rpcError: j.error });
  return j.result;
}

/** All events for POOL in [start, end], paging by cursor. Returns Map<id, {ledger, topic0, valueXdr}>. */
async function events(url, startLedger, endLedger) {
  const out = new Map();
  let cursor;
  for (let page = 0; page < 1000; page++) {
    const params = { filters: [{ type: "contract", contractIds: CONTRACTS, topics: [["**"]] }], pagination: { limit: 200, ...(cursor ? { cursor } : {}) } };
    if (!cursor) params.startLedger = startLedger;
    let r;
    try {
      r = await rpc(url, "getEvents", params);
    } catch (e) {
      if (e.rpcError?.code === -32002) return { out, handoff: e.rpcError.data?.fromLedger };
      throw e;
    }
    for (const ev of r.events ?? []) {
      if (ev.ledger > endLedger) return { out };
      out.set(ev.id, { ledger: ev.ledger, contractId: ev.contractId, txHash: ev.txHash, topic0: ev.topic?.[0], value: ev.value });
    }
    if (!r.events?.length || !r.cursor) return { out };
    cursor = r.cursor;
  }
  return { out };
}

const health = await rpc(RPC, "getHealth");
const tip = health.latestLedger;
const btip = (await rpc(BOOTNODE, "getLatestLedger")).sequence;
const cutoff = tip - (REDIRECT_DAYS * 24 * 3600) / LEDGER_SECONDS; // bootnode serves ledger < cutoff
const end = cutoff - 10;
// The overlap is [oldest ledger the public RPC still has, bootnode cutoff).
const start = Math.max(health.oldestLedger + 50, end - LEDGERS);
console.log(`rpc tip ${tip} (oldest ${health.oldestLedger}) · bootnode tip ${btip} · bootnode cutoff ≈ ${cutoff} · comparing ledgers ${start}..${end} (${LEDGERS}) for ${CONTRACTS.length} contracts`);

const [a, b] = await Promise.all([events(RPC, start, end), events(BOOTNODE, start, end)]);
if (b.handoff) console.log(`bootnode handed off at fromLedger=${b.handoff} (expected once the range enters the retention window)`);

const onlyRpc = [...a.out.keys()].filter((k) => !b.out.has(k));
const onlyBoot = [...b.out.keys()].filter((k) => !a.out.has(k));
const differing = [...a.out.keys()].filter((k) => b.out.has(k) && JSON.stringify(a.out.get(k)) !== JSON.stringify(b.out.get(k)));

console.log(`public rpc: ${a.out.size} events · bootnode: ${b.out.size} events`);
console.log(`only in rpc: ${onlyRpc.length} · only in bootnode: ${onlyBoot.length} · differing: ${differing.length}`);
for (const k of [...onlyRpc, ...onlyBoot, ...differing].slice(0, 5)) console.log("  e.g.", k);
if (a.out.size === 0) console.log("WARNING: the public RPC returned no events in this window — the comparison is vacuous; widen --ledgers or wait for activity");
const ok = onlyRpc.length === 0 && onlyBoot.length === 0 && differing.length === 0;
console.log(ok ? "OK — archive matches the public RPC over the overlap window" : "MISMATCH — do not trust this archive");
process.exit(ok ? 0 : 1);
