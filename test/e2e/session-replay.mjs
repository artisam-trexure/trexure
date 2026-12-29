// Session replay privacy check (#327): records a real browser session on seeded
// data, decodes what would reach PostHog and looks for anything readable in it.
//
// This script plays PostHog, so nothing leaves the machine. Start the app with:
//   ENABLE_SESSION_REPLAY=true POSTHOG_KEY=phc_localtest POSTHOG_HOST=http://localhost:8327
//
// Usage: node test/e2e/session-replay.mjs
//   BASE_URL             default http://localhost:3000
//   SEED_ADMIN_USERNAME  default admin; SEED_ADMIN_PASSWORD required
//   CHROMIUM_PATH        optional, a browser other than Playwright's own
//   DUMP                 optional, a file for the decoded recording
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";
import { chromium } from "playwright";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const PASSWORD = process.env.SEED_ADMIN_PASSWORD;
if (!PASSWORD) throw new Error("SEED_ADMIN_PASSWORD is required");

/** An address as recordings may show it. */
const TEMPLATE = new RegExp(`^${BASE}/(payments(/new|/\\[id\\])?|employees(/new)?|other)?$`);

const received = []; // { headers, url, events }
const posthog = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    const text = (raw[0] === 0x1f ? gunzipSync(raw) : raw).toString("utf8");
    received.push({ url: req.url, headers: req.headers, events: [JSON.parse(text)].flat() });
    res.end("{}");
  });
}).listen(8327);

/** The recorder packs parts of an event as gzip in a latin1 string. */
const unpack = (v) =>
  typeof v === "string" && v.startsWith("\x1f\x8b") ? JSON.parse(gunzipSync(Buffer.from(v, "latin1")).toString("utf8")) : v;
/** Not page content: element names, a setting of the recorder, and page addresses, which are checked on their own. */
const NOT_CONTENT = new Set(["tagName", "person_profiles"]);
/** Left readable so that a replay shows the layout. Class names are still searched for ids. */
const LAYOUT = new Set(["class", "_cssText"]);
/** Every string in a value that could hold page content. */
function strings(value, skip = LAYOUT, key = "") {
  const v = unpack(value);
  if (typeof v === "string") return NOT_CONTENT.has(key) || skip.has(key) || (key === "href" && TEMPLATE.test(v)) ? [] : [v];
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => strings(x, skip, k));
  return [];
}

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  // The library drops everything from a browser that looks automated, so this one
  // has to look ordinary; otherwise there would be nothing to check.
  const page = await browser.newPage({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    Object.defineProperty(navigator, "userAgentData", { get: () => undefined });
  });
  const requests = [];
  const errors = [];
  page.on("request", (r) => requests.push(new URL(r.url())));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const relayed = () => requests.filter((u) => u.pathname.startsWith("/api/replay"));
  /** Give the recorder time to send what it has. */
  const settle = () => page.waitForTimeout(3500);

  await page.goto(`${BASE}/login`);
  await page.getByLabel("Username").fill(process.env.SEED_ADMIN_USERNAME ?? "admin");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const banner = page.getByRole("region", { name: "Session recording" });
  await banner.waitFor();
  await settle();
  check(relayed().length === 0, "no replay request before a choice");

  await banner.getByRole("button", { name: "Decline" }).click();
  await page.goto(`${BASE}/payments`, { waitUntil: "networkidle" });
  await settle();
  check(relayed().length === 0 && (await banner.count()) === 0, "no replay request after Decline, and no second question");

  await page.goto(`${BASE}/privacy`);
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByText("Session recording is on for you.").waitFor();

  // Everything a person could read, or find in an attribute, on the recorded pages.
  const readable = new Set();
  const collect = async () => {
    const found = await page.evaluate(() => [
      document.title,
      document.body.innerText,
      ...[...document.querySelectorAll("body *")].flatMap((e) =>
        ["title", "href", "value", "alt", "aria-label", "placeholder", "data-full-value"].map((a) => e.getAttribute(a) ?? ""),
      ),
      ...[...document.querySelectorAll("input, textarea")].map((e) => e.value),
    ]);
    for (const word of found.join(" ").split(/[\s/?&=:,;()"“”→·]+/)) if (word.length >= 5) readable.add(word);
  };
  const nav = (name) => page.getByRole("complementary").getByRole("link", { name, exact: true }).click();

  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await collect();
  await nav("Payments");
  await page.waitForURL("**/payments");
  await page.waitForLoadState("networkidle");
  await collect();
  await page.locator('tbody a[href^="/payments/c"], tbody a[href^="/payments/p"]').first().click();
  await page.getByRole("heading", { name: "Payment Lifecycle" }).waitFor();
  const paymentId = new URL(page.url()).pathname.split("/").pop();
  readable.add(paymentId);
  await page.getByRole("button", { name: "Apply View Key" }).click();
  await page.getByText("Decrypted in enclave").waitFor();
  await collect();
  await nav("People");
  await page.waitForURL("**/employees");
  await page.waitForLoadState("networkidle");
  await collect();
  await nav("New Payment");
  await page.getByLabel("Recipient Reference").fill("Zenaida Quillfeather");
  await page.getByLabel("Amount").fill("98765.43");
  await collect();

  const events = () => received.flatMap((r) => r.events);
  const typed = () =>
    events().flatMap((e) => e.properties.$snapshot_data).filter((s) => s.type === 3 && unpack(s.data)?.source === 5).map((s) => unpack(s.data).text);
  // The recorder sends in batches: wait for the last thing typed, or the checks below would miss it.
  for (let i = 0; i < 40 && typed().length < 2; i++) await page.waitForTimeout(500);
  await settle();
  if (events().length === 0) throw new Error("no recording arrived, so there is nothing to check");
  console.log(`     ${received.length} requests, ${events().length} recordings`);
  check(events().every((e) => e.event === "$snapshot"), "only recordings are sent, no other event");
  check(
    received.every(({ headers: h }) => !h.cookie && !h.referer && !h["x-forwarded-for"] && !/Chrome/.test(h["user-agent"] ?? "")),
    "no cookie, address or browser header is passed on",
  );
  const snapshots = events().flatMap((e) => e.properties.$snapshot_data);
  const types = new Set(snapshots.map((s) => s.type));
  check(types.has(2) && types.has(3), "there is a full page and changes to it");

  if (process.env.DUMP) writeFileSync(process.env.DUMP, JSON.stringify(events(), (_k, v) => unpack(v)));
  const sent = strings(events().map((e) => e.properties)).join("\n");
  const leaked = [...readable].filter((w) => sent.includes(w));
  check(leaked.length === 0, `none of the ${readable.size} readable words is in the recording${leaked.length ? `: ${leaked.slice(0, 20).join(" | ")}` : ""}`);
  check(!/\bc[a-z0-9]{24}\b|0x[0-9a-f]{16}|\bG[A-Z2-7]{55}\b|intent_/.test(strings(events().map((e) => e.properties), new Set(["_cssText"])).join("\n")), "no id, hash or address in the recording");
  // Ids, hashes and links are far longer than any word, so a long mask means that lengths show.
  check(!/\*{25}/.test(sent), "a mask does not show the length of an id, hash or link");
  check(typed().includes("****") && typed().every((t) => t === "" || t === "****"), `typed values all have the same mask: ${[...new Set(typed())].join(", ")}`);
  const attributes = [];
  const walk = (value) => {
    const v = unpack(value);
    if (!v || typeof v !== "object") return;
    const own = unpack(v.attributes); // an element's own; in a change event it is a list of them
    if (own && !Array.isArray(own)) attributes.push(...Object.entries(own));
    Object.values(v).forEach(walk);
  };
  walk(snapshots);
  const text = attributes.filter(([, v]) => typeof v === "string" && v !== "");
  check(text.some(([k, v]) => k === "class" && /flex/.test(v)) && text.some(([k, v]) => k === "_cssText" && /\{/.test(v)), "the layout is in the recording");
  const shown = [...new Set(text.filter(([k, v]) => !LAYOUT.has(k) && !k.startsWith("rr_") && !/^\**$/.test(v)).map(([k]) => k))];
  check(shown.length === 0, `every other attribute is hidden${shown.length ? `: ${shown.join(", ")}` : ""}`);
  const hrefs = [...new Set(snapshots.map((s) => s.data?.href ?? s.data?.payload?.href).filter(Boolean))];
  check(hrefs.includes(`${BASE}/payments/[id]`) && hrefs.every((u) => TEMPLATE.test(u)), `addresses are templates: ${hrefs.join(", ")}`);

  await nav("Payroll");
  await page.waitForURL("**/payroll");
  await settle();
  const before = events().flatMap((e) => e.properties.$snapshot_data).length;
  await page.mouse.move(300, 300);
  await page.mouse.move(500, 400);
  await page.mouse.wheel(0, 300);
  await settle();
  check(events().flatMap((e) => e.properties.$snapshot_data).length === before, "nothing is recorded on a page outside the list");

  check(requests.every((u) => u.origin === new URL(BASE).origin || u.protocol !== "http:" && u.protocol !== "https:"), "the browser talked only to our own address");
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors[0]}` : ""}`);
} finally {
  await browser.close();
  posthog.close();
}
console.log(`\n${failures.length} failing`);
process.exit(failures.length ? 1 : 0);
