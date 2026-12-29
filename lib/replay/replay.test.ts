import { describe, expect, it } from "vitest";
import { consentCookie, readConsent, REPLAY_CONSENT_COOKIE } from "./consent";
import { recordedPage, replayUrl } from "./pages";

describe("pages that may be recorded", () => {
  it.each([
    ["/", "/"],
    ["/payments", "/payments"],
    ["/payments/new", "/payments/new"],
    ["/payments/cmy8xmy4c0002w7uy4ntcooco", "/payments/[id]"],
    ["/receipts/cmy8xmy4c0002w7uy4ntcooco", "/receipts/[id]"],
    ["/employees", "/employees"],
    ["/employees/new", "/employees/new"],
    ["/reports/fx", "/reports/fx"],
  ])("%s as %s", (path, template) => expect(recordedPage(path)).toBe(template));

  it.each([
    "/login", "/signup", "/invite", "/claim", "/claim/access", "/portal", "/portal/payslips/p1", "/verify/token",
    "/pool", "/pool/batches/b1/p1", "/payroll", "/payroll/r1", "/employees/e1", "/settings", "/settings/team",
    "/admin", "/yield", "/privacy", "/reports/payroll", "/reports/disclosure", "/payments/p1/anything", "/a-new-page",
  ])("never %s", (path) => expect(recordedPage(path)).toBeNull());

  it("sends addresses without ids, query or fragment", () => {
    expect(replayUrl("https://app.test/payments/cmy8?x=secret#frag")).toBe("https://app.test/payments/[id]");
    expect(replayUrl("https://app.test/claim/access?t=token")).toBe("https://app.test/other");
    expect(replayUrl("not a url")).toBe("/other");
  });
});

describe("consent cookie", () => {
  const valueOf = (cookie: string) => cookie.split(";")[0]!.slice(REPLAY_CONSENT_COOKIE.length + 1);

  it("round-trips the choice for that user only", () => {
    expect(readConsent(valueOf(consentCookie("accepted", "u1")), "u1")).toBe("accepted");
    expect(readConsent(valueOf(consentCookie("declined", "u1")), "u1")).toBe("declined");
    expect(readConsent(valueOf(consentCookie("accepted", "u1")), "u2")).toBeNull();
  });
  it.each([undefined, "", "accepted", "yes.u1", ".u1"])("%s is no choice", (v) => expect(readConsent(v, "u1")).toBeNull());
});
