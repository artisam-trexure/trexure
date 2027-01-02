// Check the client library as its users get it (#323): build and pack sdk/,
// look through the packed files, install the tarball in an empty project,
// type-check the README's examples there and run a small one against a local
// mock server. Runs under whichever Node starts it (18 or later); needs the
// repo's own `pnpm install` for TypeScript, and no network.
//
//   node scripts/sdk-pack-check.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sdk = path.join(root, "sdk");
const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");

const EXPECTED = ["LICENSE", "README.md", "dist/trexure.d.ts", "dist/trexure.js", "package.json"];
const FORBIDDEN = [
  ["the internal repo", /webnxt/i],
  ["an issue number", /#\d+/],
  ["internal wording", /\bstaging\b/i],
  ["an API key", /\btrx_sk_[\w-]{20,}|\bsk_(live|test)_\w{8,}/],
  ["an npm token", /\bnpm_\w{20,}/],
  ["a Stellar secret", /\bS[A-Z2-7]{55}\b/],
  ["a private key", /BEGIN [A-Z ]*PRIVATE KEY/],
];

const exec = promisify(execFile);
const run = async (cmd, args, opts) => {
  try {
    return (await exec(cmd, args, opts)).stdout;
  } catch (err) {
    throw new Error(`${path.basename(cmd)} ${args.join(" ")} failed:\n${err.stdout ?? ""}${err.stderr ?? err.message}`);
  }
};

const work = await mkdtemp(path.join(tmpdir(), "trexure-sdk-"));
let server;
try {
  await rm(path.join(sdk, "dist"), { recursive: true, force: true });
  await run(process.execPath, [tsc, "-p", path.join(sdk, "tsconfig.build.json")], { cwd: sdk });
  const [packed] = JSON.parse(await run("npm", ["pack", "--json", "--pack-destination", work], { cwd: sdk }));
  assert.deepEqual(packed.files.map((f) => f.path).sort(), EXPECTED, "packed files");
  console.log(`packed     ${packed.name}@${packed.version}: ${EXPECTED.join(", ")}`);

  const app = path.join(work, "app");
  await mkdir(app);
  await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "app", private: true, type: "module" }));
  await run("npm", ["install", "--offline", "--no-audit", "--no-fund", path.join(work, packed.filename)], { cwd: app });

  const installed = path.join(app, "node_modules", "@trexure", "sdk");
  for (const file of EXPECTED) {
    const text = await readFile(path.join(installed, file), "utf8");
    for (const [what, pattern] of FORBIDDEN) {
      assert.ok(!pattern.test(text), `${file} contains ${what}: ${text.match(pattern)?.[0]}`);
    }
  }
  console.log("contents   no internal names, issue numbers or secrets");

  const readme = await readFile(path.join(installed, "README.md"), "utf8");
  const examples = [...readme.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(examples.length > 0, "the README has no examples");
  assert.ok(examples[0].includes("getReceipt") && examples[0].trim().split("\n").length < 10, "a receipt in under ten lines");
  await Promise.all(examples.map((code, i) => writeFile(path.join(app, `readme-${i + 1}.ts`), code)));
  await writeFile(path.join(app, "node-env.d.ts"), "declare const process: { env: Record<string, string | undefined> };\n");
  await writeFile(
    path.join(app, "example.ts"),
    `import { TrexureApiError, TrexureClient, type CreatedPayment } from "@trexure/sdk";

const client = new TrexureClient({ apiKey: "test-key", baseUrl: process.env.BASE_URL });
const payment: CreatedPayment = await client.createPayment(
  { recipientRef: "r", amount: "1.00", sourceAsset: "XLM", targetCurrency: "PHP", anchorId: "a" },
  { idempotencyKey: "k1" },
);
const receipt = await client.getReceipt(payment.id);
const list = await client.listPayments({ limit: 1 });
const missing = await client.getReceipt("missing").catch((err: unknown) => {
  if (err instanceof TrexureApiError) return { status: err.status, detail: err.detail };
  throw err;
});
console.log(JSON.stringify({ payment, receipt, list, missing }));
`,
  );
  await writeFile(
    path.join(app, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { target: "ES2022", module: "NodeNext", strict: true, types: [], outDir: "out" },
    }),
  );
  await run(process.execPath, [tsc, "-p", app], { cwd: app });
  console.log(`types      ${examples.length} README examples and the test example compile`);

  const seen = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({ call: `${req.method} ${req.url}`, key: req.headers.authorization, idem: req.headers["idempotency-key"], body });
      const [status, answer] = {
        "POST /api/payments": [201, { id: "pay_1", status: "PENDING" }],
        "GET /api/payments/pay_1/receipt": [200, { id: "rcpt_1", paymentId: "pay_1" }],
        "GET /api/payments?limit=1": [200, { items: [], nextCursor: null }],
      }[`${req.method} ${req.url}`] ?? [404, { title: "Not found", detail: "No such payment" }];
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const out = await run(process.execPath, [path.join(app, "out", "example.js")], {
    cwd: app,
    env: { ...process.env, BASE_URL: `http://127.0.0.1:${server.address().port}` },
  });
  assert.deepEqual(JSON.parse(out), {
    payment: { id: "pay_1", status: "PENDING" },
    receipt: { id: "rcpt_1", paymentId: "pay_1" },
    list: { items: [], nextCursor: null },
    missing: { status: 404, detail: "No such payment" },
  });
  assert.equal(seen.length, 4);
  assert.ok(seen.every((r) => r.key === "Bearer test-key"), "every call carries the key");
  assert.equal(seen[0].idem, "k1");
  assert.equal(JSON.parse(seen[0].body).amount, "1.00");
  console.log("example    create, receipt, list and a 404 against the mock server");
  console.log(`OK on Node ${process.version}`);
} finally {
  server?.close();
  await rm(work, { recursive: true, force: true });
}
