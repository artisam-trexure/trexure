import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { homedir } from "node:os";
import { AppError } from "@/lib/http/problem";

const h = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("@/lib/env", () => ({
  env: {
    ENABLE_SPP_RAIL: true,
    SPP_BIN: "spp",
    SPP_DATA_DIR: ".spp/data",
    SPP_STELLAR_CONFIG_DIR: ".spp/stellar",
    SPP_CIRCUITS_DIR: "~/.local/share/stellar-private-payments/circuits",
    SPP_ACCOUNT_ALIAS: "trexure-op",
    SPP_POOL_CONTRACT_ID: "CD2W5LURL6GXAJTZVADMRVZPXIZTTPJH5TBMMQ5G4A6XPCMUJ2OHXZ4L",
    SPP_BOOTNODE_URL: "https://bootnode.dev-nethermind.xyz",
  },
}));

import { runSpp, sppOverview, sppNotes, sppKeys, sppArgs, SppOutcomeUnknownError, submittedTxHash, childEnv, sppSupportsSignAs, _resetSignAsSupport } from "@/lib/spp/cli";

/** Await a rejection as a typed AppError (runSpp resolves to `unknown`, so `.catch` widens). */
async function failure(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (e) {
    return e as AppError;
  }
  throw new Error("expected rejection");
}

const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

/** A fake child process: emits the given stdout/stderr then exits with `code`. */
function fakeChild({ stdout = "", stderr = "", code = 0, hang = false } = {}) {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn> };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn(() => {
    child.emit("close", null, "SIGTERM");
    return true;
  });
  if (!hang) {
    setTimeout(() => {
      // The real CLI streams JSON log lines on stderr and prints ONE pretty JSON result on stdout.
      if (stderr) child.stderr.emit("data", Buffer.from(stderr));
      if (stdout) child.stdout.emit("data", Buffer.from(stdout));
      child.emit("close", code, null);
    }, 0);
  }
  return child;
}

beforeEach(() => vi.clearAllMocks());

describe("sppArgs", () => {
  it("always passes the isolated data/config/circuits dirs and --json, and the account when given", () => {
    expect(sppArgs(["overview"], { account: "trexure-op" })).toEqual([
      "--json",
      "--data-dir", ".spp/data",
      "--stellar-config-dir", ".spp/stellar",
      // `~/` is expanded — the CLI does not do it for us.
      "--circuits-dir", `${homedir()}/.local/share/stellar-private-payments/circuits`,
      "--account", "trexure-op",
      "overview",
    ]);
    expect(sppArgs(["version"])).not.toContain("--account");
  });

  it("a tenant identity gets its own data dir and, when it differs from the owner, a --sign-as fee payer (#278)", () => {
    const args = sppArgs(["deposit"], { account: "tenant-t1", dataDir: ".spp/data/tenants/t1", signAs: "trexure-op" });
    expect(args).toContain(".spp/data/tenants/t1");
    expect(args.slice(args.indexOf("--sign-as"), args.indexOf("--sign-as") + 2)).toEqual(["--sign-as", "trexure-op"]);
    // owner == payer → no flag
    expect(sppArgs(["deposit"], { account: "trexure-op", signAs: "trexure-op" })).not.toContain("--sign-as");
  });
});

describe("sppSupportsSignAs (#278)", () => {
  beforeEach(() => _resetSignAsSupport());

  it("is true when `spp --help` advertises --sign-as, false otherwise, and cached per process", async () => {
    h.spawn.mockReturnValue(fakeChild({ stdout: "Usage: spp [OPTIONS]\n      --sign-as <SIGN_AS>  pay fees\n" }));
    expect(await sppSupportsSignAs()).toBe(true);
    expect(await sppSupportsSignAs()).toBe(true);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    _resetSignAsSupport();
    h.spawn.mockReturnValue(fakeChild({ stdout: "Usage: spp [OPTIONS]\n      --account <ACCOUNT>\n" }));
    expect(await sppSupportsSignAs()).toBe(false);
  });

  it("is false when the binary is missing", async () => {
    const child = fakeChild({ hang: true });
    h.spawn.mockReturnValue(child);
    setTimeout(() => child.emit("error", new Error("ENOENT")), 0);
    expect(await sppSupportsSignAs()).toBe(false);
  });
});

describe("runSpp", () => {
  it("parses the single JSON result object on stdout and ignores stderr log lines", async () => {
    h.spawn.mockReturnValue(
      fakeChild({ stdout: fixture("keys.json"), stderr: '{"level":"INFO","message":"running external stellar command"}\n' }),
    );
    const out = await runSpp<{ account: string }>(["keys"], { account: "trexure-op" });
    expect(out.account).toBe("GA6N25U5KNP667K6B2HTZH3BQG6AKYNNYS3BWS4FHZ7IV2QWIBI3P6CQ");
    expect(h.spawn).toHaveBeenCalledWith("spp", expect.arrayContaining(["keys", "--json"]), expect.objectContaining({ stdio: ["ignore", "pipe", "pipe"] }));
  });

  it("maps a non-zero exit to a 502 carrying the CLI's final Error line, never the alias", async () => {
    h.spawn.mockReturnValue(
      fakeChild({
        code: 1,
        stderr:
          '{"level":"INFO","message":"x","alias":"\\"<redacted>\\""}\nError: `stellar keys public-key trexure-op` failed: ❌ error: Failed to find config identity for trexure-op\n',
      }),
    );
    const err = await failure(runSpp(["notes"], { account: "trexure-op" }));
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(502);
    expect(err.detail).toContain("Failed to find config identity");
    expect(err.detail).not.toContain("trexure-op");
  });

  it("returns null for a command that succeeds without printing a result (e.g. onboard)", async () => {
    h.spawn.mockReturnValue(fakeChild({ stdout: "", stderr: '{"message":"Registration confirmed: ' + "a".repeat(64) + '"}\n' }));
    expect(await runSpp(["onboard", "--accept"], { account: "t" })).toBeNull();
  });

  it("maps a stdout that is not JSON to a 502", async () => {
    h.spawn.mockReturnValue(fakeChild({ stdout: "not json" }));
    const err = await failure(runSpp(["overview"]));
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(502);
  });

  it("kills the process on timeout and reports the outcome as UNKNOWN (the tx may have been submitted)", async () => {
    const child = fakeChild({ hang: true });
    h.spawn.mockReturnValue(child);
    setTimeout(() => child.stderr.emit("data", Buffer.from('{"message":"transaction_submitted","hash":"' + "a".repeat(64) + '"}\n')), 5);
    const err = await failure(runSpp(["withdraw"], { timeoutMs: 40 }));
    expect(err).toBeInstanceOf(SppOutcomeUnknownError);
    expect(err.status).toBe(502);
    expect(err.detail).toMatch(/timed out/i);
    expect((err as SppOutcomeUnknownError).txHash).toBe("a".repeat(64));
    expect(child.kill).toHaveBeenCalled();
  });

  it("treats a non-zero exit AFTER a submitted tx hash as outcome-unknown, not a clean failure", async () => {
    h.spawn.mockReturnValue(
      fakeChild({ code: 1, stderr: '{"message":"transaction_submitted","hash":"' + "b".repeat(64) + '"}\nError: confirmation polling failed: RPC 503\n' }),
    );
    const err = await failure(runSpp(["withdraw"], { account: "trexure-op" }));
    expect(err).toBeInstanceOf(SppOutcomeUnknownError);
    expect((err as SppOutcomeUnknownError).txHash).toBe("b".repeat(64));
  });

  it("a non-zero exit with NO submitted hash is a plain (pre-submission) failure", async () => {
    h.spawn.mockReturnValue(fakeChild({ code: 1, stderr: "Error: insufficient balance\n" }));
    const err = await failure(runSpp(["withdraw"]));
    expect(err).toBeInstanceOf(AppError);
    expect(err).not.toBeInstanceOf(SppOutcomeUnknownError);
  });

  it("submittedTxHash only matches the transaction_submitted log line", () => {
    expect(submittedTxHash('{"message":"x","hash":"' + "c".repeat(64) + '"}')).toBeNull();
    expect(submittedTxHash('{"message":"transaction_submitted","hash":"' + "c".repeat(64) + '"}')).toBe("c".repeat(64));
  });

  it("passes only an allowlisted environment to the child (no DB/S3/session secrets)", async () => {
    // Synthetic source — never mutate the real process.env (vitest runs all
    // suites in ONE fork, so a leaked DATABASE_URL breaks every later DB suite).
    const source = {
      NODE_ENV: "test",
      HOME: "/home/x",
      PATH: "/usr/bin",
      STELLAR_NETWORK: "testnet",
      STELLAR_RPC_URL: "https://rpc",
      DATABASE_URL: "postgresql://secret",
      MASTER_ENCRYPTION_KEY: "nope",
      S3_SECRET_ACCESS_KEY: "nope",
      CSRF_SECRET: "nope",
    } as NodeJS.ProcessEnv;
    const env = childEnv(source);
    expect(env).toEqual({ NODE_ENV: "test", HOME: "/home/x", PATH: "/usr/bin", STELLAR_NETWORK: "testnet", STELLAR_RPC_URL: "https://rpc" });

    // …and runSpp actually uses it for the spawn.
    h.spawn.mockReturnValue(fakeChild({ stdout: fixture("keys.json") }));
    await runSpp(["keys"]);
    const spawned = h.spawn.mock.calls[0]?.[2]?.env as Record<string, string>;
    expect(spawned.DATABASE_URL).toBeUndefined();
    expect(spawned.PATH).toBeDefined();
  });

  it("maps a missing binary (spawn error) to a 502", async () => {
    const child = fakeChild({ hang: true });
    h.spawn.mockReturnValue(child);
    setTimeout(() => child.emit("error", Object.assign(new Error("spawn spp ENOENT"), { code: "ENOENT" })), 0);
    const err = await failure(runSpp(["overview"]));
    expect(err.status).toBe(502);
    expect(err.detail).toMatch(/not installed|ENOENT/i);
  });
});

describe("typed helpers (real captured fixtures)", () => {
  it("sppOverview exposes the operator account, registration and the configured pool", async () => {
    h.spawn.mockReturnValue(fakeChild({ stdout: fixture("overview.json") }));
    const o = await sppOverview();
    expect(o.registered).toBe(true);
    expect(o.network).toBe("testnet");
    const pool = o.pools.find((p) => p.pool_contract_id === "CD2W5LURL6GXAJTZVADMRVZPXIZTTPJH5TBMMQ5G4A6XPCMUJ2OHXZ4L");
    expect(pool?.asset).toBe("XLM (native)");
    expect(pool?.balance).toBe("15 XLM");
  });

  it("sppNotes returns commitments with leaf index and spent state", async () => {
    h.spawn.mockReturnValue(fakeChild({ stdout: fixture("notes.json") }));
    const n = await sppNotes({ unspent: true });
    expect(n.notes[0]?.commitment).toMatch(/^0x[0-9a-f]{64}$/);
    expect(typeof n.notes[0]?.leaf_index).toBe("number");
    expect(h.spawn.mock.calls[0]?.[1]).toContain("--unspent");
  });

  it("sppKeys returns the note and encryption public keys", async () => {
    h.spawn.mockReturnValue(fakeChild({ stdout: fixture("keys.json") }));
    const k = await sppKeys();
    expect(k.note_public_key).toMatch(/^0x/);
    expect(k.encryption_public_key).toMatch(/^0x/);
  });
});
