import "server-only";

import { spawn } from "node:child_process";
import { homedir } from "node:os";

import { env } from "@/lib/env";
import { AppError } from "@/lib/http/problem";
import { logger } from "@/lib/log";

/**
 * Typed wrapper around the Stellar Private Payments CLI (`spp`) in `--json`
 * mode (#267, epic #266). The CLI is the supported server-side surface: the
 * Rust SDK underneath it, SQLite state per `--data-dir`, signing delegated to
 * `stellar keys` aliases (the operator's Stellar secret is what derives the
 * SPP privacy keys — see docs/spp/README.md for the custody model).
 *
 * Output contract, verified against real runs (fixtures in `__fixtures__/`):
 * - stdout: exactly ONE pretty-printed JSON object — the command's result
 *   (a few commands, e.g. `onboard`, print nothing on success → `null`);
 * - stderr: streamed JSON log lines, and on failure a final `Error: …` line;
 * - exit code 0 on success, 1 on failure.
 * The CLI redacts the account alias in its own logs; we never add it back.
 */

/** A successful run's parsed result; `null` when the command printed nothing (e.g. `onboard`). */
export type SppRunResult<T> = T | null;

export type SppRunOptions = {
  /** `stellar keys` alias to act as. Omit for account-less commands (`version`, `config`). */
  account?: string;
  /** Wallet/indexer directory. Defaults to the platform operator's; per-tenant identities get their own (#278). */
  dataDir?: string;
  /** Separate fee-payer alias (`--sign-as`, upstream ≥ 2026-09-10). Only passed when the installed CLI supports it. */
  signAs?: string;
  /** A proof takes ~15 s on a laptop; sync can add ~20 s. */
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Thrown when we cannot know whether the CLI's transaction landed: the process
 * was killed on timeout after (possibly) submitting, or it exited non-zero
 * AFTER logging a submitted tx hash. Callers that mark state before calling
 * must NOT roll back on this — the money may have moved. `txHash` is set when
 * the CLI got as far as logging it.
 */
export class SppOutcomeUnknownError extends AppError {
  readonly code = "SPP_OUTCOME_UNKNOWN" as const;
  constructor(detail: string, readonly txHash: string | null) {
    super(502, "SPP outcome unknown", detail);
    this.name = "SppOutcomeUnknownError";
  }
}

/** The tx hash the CLI logged on stderr (`transaction_submitted`), if it got that far. */
export function submittedTxHash(stderr: string): string | null {
  for (const line of stderr.split("\n")) {
    if (!line.includes("transaction_submitted")) continue;
    const m = /"hash":"([0-9a-f]{64})"/.exec(line);
    if (m?.[1]) return m[1];
  }
  return null;
}

/**
 * Only what the CLI and the Stellar CLI it shells out to need. Our DB / S3 /
 * session secrets must not ride along into a third-party binary.
 */
export function childEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { NODE_ENV: source.NODE_ENV };
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue;
    if (["HOME", "PATH", "TMPDIR", "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "RUST_LOG"].includes(k) || k.startsWith("STELLAR_")) {
      out[k] = v;
    }
  }
  return out;
}

function expandHome(p: string): string {
  return p.startsWith("~/") ? `${homedir()}/${p.slice(2)}` : p;
}

/** The argv passed to `spp` — exported so the exact invocation is testable. */
export function sppArgs(command: string[], opts: { account?: string; dataDir?: string; signAs?: string } = {}): string[] {
  const args = [
    "--json",
    "--data-dir", opts.dataDir ?? env.SPP_DATA_DIR,
    "--stellar-config-dir", env.SPP_STELLAR_CONFIG_DIR,
    // Must be explicit: the release binary's built-in default is a GitHub-runner path.
    "--circuits-dir", expandHome(env.SPP_CIRCUITS_DIR),
  ];
  if (opts.account) args.push("--account", opts.account);
  if (opts.signAs && opts.signAs !== opts.account) args.push("--sign-as", opts.signAs);
  return [...args, ...command];
}

let signAsSupport: Promise<boolean> | null = null;
/**
 * Does the installed `spp` accept `--sign-as`? Added upstream on 2026-09-10
 * (#576), after the cli-v0.1.2 release, so it is detected from `spp --help`
 * once per process rather than assumed. Without it a tenant identity simply
 * pays its own fees.
 */
export function sppSupportsSignAs(): Promise<boolean> {
  if (!signAsSupport) {
    signAsSupport = new Promise<boolean>((resolve) => {
      let out = "";
      const child = spawn(env.SPP_BIN, ["--help"], { stdio: ["ignore", "pipe", "pipe"], env: childEnv() });
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.on("error", () => resolve(false));
      child.on("close", () => resolve(/--sign-as/.test(out)));
    });
  }
  return signAsSupport;
}
/** Test hook. */
export function _resetSignAsSupport(): void {
  signAsSupport = null;
}

/** The last `Error: …` line the CLI printed, with the operator alias scrubbed. */
function failureDetail(stderr: string, alias: string | undefined): string {
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  const errLine = [...lines].reverse().find((l) => l.startsWith("Error:")) ?? lines.at(-1) ?? "spp exited with an error";
  const scrubbed = alias ? errLine.split(alias).join("<account>") : errLine;
  return scrubbed.slice(0, 400);
}

/** Spawn `spp <command>` and return its parsed JSON result. Throws AppError(502) on any failure. */
export async function runSpp<T = unknown>(command: string[], opts: SppRunOptions = {}): Promise<T> {
  const { result } = await runSppRaw<T>(command, opts);
  return result as T;
}

/** Like `runSpp`, but also returns stderr (the CLI's JSON log lines) for commands whose facts only appear there. */
export async function runSppRaw<T = unknown>(command: string[], opts: SppRunOptions = {}): Promise<{ result: SppRunResult<T>; stderr: string }> {
  const args = sppArgs(command, { account: opts.account, dataDir: opts.dataDir, signAs: opts.signAs });
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const started = Date.now();

  const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    let out = "";
    let err = "";
    let settled = false;
    const child = spawn(env.SPP_BIN, args, { stdio: ["ignore", "pipe", "pipe"], env: childEnv() });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      // Killing the CLI mid-confirmation does not un-submit its transaction.
      reject(new SppOutcomeUnknownError(`spp ${command[0]} timed out after ${timeoutMs} ms`, submittedTxHash(err)));
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const detail = e.code === "ENOENT" ? `spp binary not installed or not on PATH (${env.SPP_BIN})` : e.message;
      reject(new AppError(502, "SPP rail error", detail));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) return resolve({ stdout: out, stderr: err });
      const hash = submittedTxHash(err);
      if (hash) return reject(new SppOutcomeUnknownError(failureDetail(err, opts.account), hash));
      reject(new AppError(502, "SPP rail error", failureDetail(err, opts.account)));
    });
  });

  let parsed: SppRunResult<T> = null;
  if (stdout.trim().length > 0) {
    try {
      parsed = JSON.parse(stdout) as T;
    } catch {
      logger.error({ command: command[0], stdoutBytes: stdout.length }, "spp.output.unparseable");
      throw new AppError(502, "SPP rail error", `spp ${command[0]} returned no JSON result`);
    }
  }
  logger.info({ command: command[0], ms: Date.now() - started }, "spp.command.ok");
  return { result: parsed, stderr };
}

// ---------------------------------------------------------------------------
// Typed helpers. Shapes mirror the CLI's JSON output (fixtures captured from
// v0.1.2 against testnet). Money shows up as display strings ("15 XLM"); P2
// parses amounts where it needs numbers.
// ---------------------------------------------------------------------------

export type SppPool = {
  pool_contract_id: string;
  pool_link: string;
  token_contract_id: string;
  token_link: string;
  asset: string;
  balance: string;
};

export type SppOverview = {
  network: string;
  rpc_url: string;
  account: string;
  account_link: string;
  registered: boolean;
  pools: SppPool[];
  asp_membership: { contract_id: string; link: string };
  asp_non_membership: { contract_id: string; link: string };
  public_key_registry: { contract_id: string; link: string };
};

export type SppNote = {
  commitment: string;
  pool_contract_id: string;
  pool_link: string;
  asset: string;
  amount: string;
  spent: boolean;
  leaf_index: number;
  created_at_ledger: number;
  ledger_link: string;
};

export type SppNotes = {
  account: string;
  total: number;
  unspent: number;
  spent: number;
  shown: number;
  notes: SppNote[];
};

export type SppKeys = { account: string; note_public_key: string; encryption_public_key: string };

/**
 * Who acts: a `stellar keys` alias + its wallet directory. The platform
 * operator by default; a tenant identity (#278) when per-tenant identities are
 * on. `signAs` names the fee-payer when it differs from the note owner.
 */
export type SppIdentity = { account: string; dataDir: string; signAs?: string };
export const operatorIdentity = (): SppIdentity => ({ account: env.SPP_ACCOUNT_ALIAS, dataDir: env.SPP_DATA_DIR });

/** Pools, balances, contracts and registration status. Syncs the local indexer first. */
export function sppOverview(opts: Pick<SppRunOptions, "timeoutMs"> & { identity?: SppIdentity } = {}): Promise<SppOverview> {
  const id = opts.identity ?? operatorIdentity();
  return runSpp<SppOverview>(["overview"], { account: id.account, dataDir: id.dataDir, timeoutMs: opts.timeoutMs });
}

/** Notes, newest first. */
export function sppNotes(opts: { unspent?: boolean; identity?: SppIdentity } & Pick<SppRunOptions, "timeoutMs"> = {}): Promise<SppNotes> {
  const cmd = ["notes"];
  if (opts.unspent) cmd.push("--unspent");
  const id = opts.identity ?? operatorIdentity();
  return runSpp<SppNotes>(cmd, { account: id.account, dataDir: id.dataDir, timeoutMs: opts.timeoutMs });
}

/** SPP note (BN254) and encryption (X25519) public keys. */
export function sppKeys(identity: SppIdentity = operatorIdentity()): Promise<SppKeys> {
  return runSpp<SppKeys>(["keys"], { account: identity.account, dataDir: identity.dataDir });
}
