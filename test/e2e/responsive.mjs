// Responsive regression check (#258, epic #254).
//
// For every listed route, at 320px and 390px, asserts:
//   1. the PAGE never scrolls horizontally (scrollWidth <= clientWidth);
//   2. no visible element extends past the viewport's right edge — except
//      inside an intentional horizontal scroller (`.overflow-x-auto`, i.e.
//      <TableScroll>) or an aria-hidden region (the closed mobile drawer);
//   3. zero console errors.
//
// (2) is what catches the #255 bug class: a table clipped by an
// `overflow-hidden` card passes (1) — the columns are cut off, not scrolling —
// but its cells still sit past the edge and are not inside a scroller.
//
// Behavioural, not visual: no screenshot diffing, so design churn is not noise.
//
// Usage: node test/e2e/responsive.mjs   (server on BASE_URL, seeded DB)
//   BASE_URL            default http://localhost:3000
//   SEED_ADMIN_USERNAME default admin   (tenant login; the seeded admin)
//   SEED_ADMIN_PASSWORD required
//   RECEIVER_EMAIL / RECEIVER_PASSWORD  default the seeded freelancer (maria)
import { chromium } from "playwright";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const WIDTHS = [320, 390];
const ADMIN_USER = process.env.SEED_ADMIN_USERNAME ?? "admin";
const ADMIN_PASS = process.env.SEED_ADMIN_PASSWORD;
const RECEIVER_EMAIL = process.env.RECEIVER_EMAIL ?? "maria@freelance.demo";
const RECEIVER_PASS = process.env.RECEIVER_PASSWORD ?? "demo-maria-pass-2026";
if (!ADMIN_PASS) throw new Error("SEED_ADMIN_PASSWORD is required");

// Routes needing an id are resolved from the list pages after login (":first"
// = the first row link on the parent list), so the check does not depend on
// the seed's ids.
const PUBLIC_ROUTES = ["/login", "/signup", "/privacy", "/claim/login", "/portal/login", "/verify/not-a-real-token", "/invite/not-a-real-token"];
const TENANT_ROUTES = [
  "/",
  "/payments",
  "/payments/new",
  { list: "/payments", linkPrefix: "/payments/" },
  "/employees",
  "/employees/new",
  { list: "/employees", linkPrefix: "/employees/" },
  "/payroll",
  "/payroll/new",
  "/reports",
  "/reports/payroll",
  "/reports/fx",
  "/reports/yield",
  "/reports/disclosure",
  "/settings",
  "/settings/api-keys",
  "/settings/team",
  "/settings/activity",
  "/pool",
  "/admin",
  "/admin/webhooks",
];
const RECEIVER_ROUTES = ["/claim"];

const failures = [];
let checked = 0;

async function audit(page, route, tag) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    const consoleErrors = [];
    // Browser-generated "Failed to load resource" lines are network status noise
    // (e.g. /api/health reporting a degraded dependency as 503), not page errors.
    const onConsole = (m) => {
      if (m.type() === "error" && !/^Failed to load resource/.test(m.text())) consoleErrors.push(m.text());
    };
    page.on("console", onConsole);
    await page.goto(BASE + route, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    const res = await page.evaluate(() => {
      const d = document.documentElement;
      const cw = d.clientWidth;
      const past = [];
      for (const e of document.querySelectorAll("body *")) {
        const b = e.getBoundingClientRect();
        if (b.width === 0 || b.right <= cw + 1) continue;
        if (e.closest(".overflow-x-auto") || e.closest("[aria-hidden='true']")) continue;
        const cs = getComputedStyle(e);
        if (cs.visibility === "hidden" || cs.display === "none") continue;
        past.push(`${e.tagName.toLowerCase()}.${String(e.className).split(" ").slice(0, 4).join(".")} right=${Math.round(b.right)}`);
      }
      return { scrollWidth: d.scrollWidth, clientWidth: cw, past };
    });
    page.off("console", onConsole);
    checked++;
    const problems = [];
    if (res.scrollWidth > res.clientWidth) problems.push(`page scrolls horizontally (${res.scrollWidth} > ${res.clientWidth})`);
    if (res.past.length) problems.push(`${res.past.length} element(s) past the viewport edge: ${res.past.slice(0, 3).join(" | ")}`);
    if (consoleErrors.length) problems.push(`${consoleErrors.length} console error(s): ${consoleErrors[0].slice(0, 160)}`);
    const status = problems.length ? "FAIL" : "ok  ";
    console.log(`${status} ${width}px ${tag} ${route}${problems.length ? "\n      - " + problems.join("\n      - ") : ""}`);
    if (problems.length) failures.push({ width, route, problems });
  }
}

async function resolve(page, spec) {
  if (typeof spec === "string") return spec;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(BASE + spec.list, { waitUntil: "networkidle" });
  const href = await page.evaluate((prefix) => {
    const a = [...document.querySelectorAll(`a[href^="${prefix}"]`)].find((el) => el.getAttribute("href") !== `${prefix}new`);
    return a ? a.getAttribute("href") : null;
  }, spec.linkPrefix);
  if (!href) throw new Error(`no ${spec.linkPrefix}<id> link on ${spec.list} — is the demo seed applied?`);
  return href;
}

const browser = await chromium.launch();
try {
  const pub = await browser.newPage();
  for (const r of PUBLIC_ROUTES) await audit(pub, r, "public ");
  await pub.close();

  const tenant = await browser.newPage();
  await tenant.goto(BASE + "/login");
  await tenant.getByLabel("Username").fill(ADMIN_USER);
  await tenant.getByLabel("Password").fill(ADMIN_PASS);
  await tenant.getByRole("button", { name: "Sign in" }).click();
  await tenant.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
  for (const spec of TENANT_ROUTES) await audit(tenant, await resolve(tenant, spec), "tenant ");
  await tenant.close();

  const receiver = await browser.newPage();
  await receiver.goto(BASE + "/claim/login");
  await receiver.getByLabel(/email/i).fill(RECEIVER_EMAIL);
  await receiver.getByLabel(/password/i).fill(RECEIVER_PASS);
  await receiver.getByRole("button", { name: /log in/i }).last().click();
  await receiver.waitForURL((u) => !u.pathname.startsWith("/claim/login"), { timeout: 60_000 });
  for (const r of RECEIVER_ROUTES) await audit(receiver, r, "receiver");
  await receiver.close();
} finally {
  await browser.close();
}

console.log(`\n${checked} page×width checks, ${failures.length} failing`);
if (failures.length) process.exit(1);
