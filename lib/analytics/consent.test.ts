import { describe, expect, it } from "vitest";
import { ANALYTICS_CONSENT_COOKIE, consentCookie, consentFromHeader, readConsent } from "./consent";

describe("consent cookie", () => {
  const pair = (cookie: string) => cookie.split(";")[0]!;
  const valueOf = (cookie: string) => pair(cookie).slice(ANALYTICS_CONSENT_COOKIE.length + 1);

  it("round-trips the choice for that user only", () => {
    expect(readConsent(valueOf(consentCookie("accepted", "u1")), "u1")).toBe("accepted");
    expect(readConsent(valueOf(consentCookie("declined", "u1")), "u1")).toBe("declined");
    expect(readConsent(valueOf(consentCookie("accepted", "u1")), "u2")).toBeNull();
  });

  it("is found among other cookies, and only under its own name", () => {
    expect(consentFromHeader(`a=1; ${pair(consentCookie("accepted", "u1"))}; b=2`, "u1")).toBe("accepted");
    expect(consentFromHeader(`x_${pair(consentCookie("accepted", "u1"))}`, "u1")).toBeNull();
    expect(consentFromHeader(null, "u1")).toBeNull();
  });

  it.each([undefined, "", "accepted", "yes.u1", ".u1"])("%s is no choice", (v) => expect(readConsent(v, "u1")).toBeNull());
});
