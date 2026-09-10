import { describe, it, expect } from "vitest";

import { buildClaimEmail, buildInvitationEmail } from "@/lib/email/templates";

const XSS = `Acme <img src=x onerror="alert(1)"> & "Co"`;

describe("email templates escape interpolated values", () => {
  it("escapes a hostile tenant name in the invitation HTML", () => {
    const msg = buildInvitationEmail({
      to: "colleague@acme.test",
      workspaceName: XSS,
      inviterName: "admin",
      role: "Finance",
      inviteUrl: "https://trexure.test/invite?t=abc",
    });

    // The tag never survives as markup — it lands as escaped text.
    expect(msg.html).not.toContain("<img");
    expect(msg.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    // The text/plain part is not markup and is left verbatim.
    expect(msg.text).toContain(XSS);
  });

  it("escapes a hostile payer name in the claim HTML", () => {
    const msg = buildClaimEmail({
      to: "receiver@acme.test",
      payerName: XSS,
      amount: "100.00",
      asset: "USDC",
      claimUrl: "https://trexure.test/claim/access?t=abc",
    });

    expect(msg.html).not.toContain("<img");
    expect(msg.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("keeps the CTA link usable", () => {
    const url = "https://trexure.test/invite?t=Zm9vYmFy-_0";
    const msg = buildInvitationEmail({
      to: "colleague@acme.test",
      workspaceName: "Acme",
      inviterName: "admin",
      role: "Viewer",
      inviteUrl: url,
    });
    expect(msg.html).toContain(`href="${url}"`);
    expect(msg.text).toContain(url);
  });
});
