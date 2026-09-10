import type { EmailMessage } from "./provider";

/**
 * Escape a value before it lands in an email's HTML body. Tenant names are
 * user-supplied at signup and these messages go to third parties, so every
 * interpolated value is escaped — the text/plain part needs no escaping.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Branded claim email (#81). Deliberately carries NO note — only the amount,
 * payer, and a single call-to-action to the auth-gated claim link. The note is
 * revealed behind receiver auth after they follow the link (see
 * `lib/receiver/claim-link.ts`), so a usable bearer credential never lands in an
 * inbox or mail log.
 */
export function buildClaimEmail(args: {
  to: string;
  payerName: string;
  amount: string;
  asset: string;
  claimUrl: string;
}): EmailMessage {
  const { to, payerName, amount, asset, claimUrl } = args;
  const payer = payerName || "a Trexure workspace";
  const subject = `You have a ${amount} ${asset} payment to claim`;

  const text = [
    `${payer} sent you a private payment of ${amount} ${asset}.`,
    ``,
    `Claim it securely here (you'll sign in first — the payment details are`,
    `revealed only to you, after you log in):`,
    claimUrl,
    ``,
    `This link is private — don't forward it. It expires in 14 days.`,
    ``,
    `— Trexure`,
  ].join("\n");

  const html = [
    `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;color:#111">`,
    `<h2 style="margin:0 0 4px">Trexure</h2>`,
    `<p style="color:#555;margin:0 0 20px">You have a payment to claim</p>`,
    `<p><strong>${escapeHtml(payer)}</strong> sent you a private payment of <strong>${escapeHtml(amount)} ${escapeHtml(asset)}</strong>.</p>`,
    `<p style="margin:24px 0">`,
    `<a href="${escapeHtml(claimUrl)}" style="background:#4f46e5;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block;font-weight:700">Claim your payment</a>`,
    `</p>`,
    `<p style="color:#555;font-size:14px">You'll sign in first — the payment details are revealed only to you, after you log in. This link is private (don't forward it) and expires in 14 days.</p>`,
    `</div>`,
  ].join("");

  return { to, subject, html, text };
}

/**
 * Team invitation email (#227). Carries the invite token in a single CTA and
 * nothing else — no workspace data, no member list. Accepting the link is where
 * the invitee sets a username and password on the existing workspace.
 */
export function buildInvitationEmail(args: {
  to: string;
  workspaceName: string;
  inviterName: string;
  role: string;
  inviteUrl: string;
}): EmailMessage {
  const { to, workspaceName, inviterName, role, inviteUrl } = args;
  const workspace = workspaceName || "a Trexure workspace";
  const subject = `${inviterName} invited you to ${workspace} on Trexure`;

  const text = [
    `${inviterName} invited you to join ${workspace} on Trexure as ${role}.`,
    ``,
    `Accept the invitation and set your password here:`,
    inviteUrl,
    ``,
    `This link is private — don't forward it. It expires in 7 days and works once.`,
    ``,
    `— Trexure`,
  ].join("\n");

  const html = [
    `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;color:#111">`,
    `<h2 style="margin:0 0 4px">Trexure</h2>`,
    `<p style="color:#555;margin:0 0 20px">You've been invited to a workspace</p>`,
    `<p><strong>${escapeHtml(inviterName)}</strong> invited you to join <strong>${escapeHtml(workspace)}</strong> as <strong>${escapeHtml(role)}</strong>.</p>`,
    `<p style="margin:24px 0">`,
    `<a href="${escapeHtml(inviteUrl)}" style="background:#4f46e5;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block;font-weight:700">Accept invitation</a>`,
    `</p>`,
    `<p style="color:#555;font-size:14px">This link is private (don't forward it), expires in 7 days, and can be used once.</p>`,
    `</div>`,
  ].join("");

  return { to, subject, html, text };
}

/**
 * Employee-portal activation email (#233). Carries the activation token in one
 * CTA and nothing else — no pay figures, no package detail. The portal is where
 * that lives, behind the password this link is used to set.
 */
export function buildEmployeeActivationEmail(args: {
  to: string;
  employerName: string;
  employeeName: string;
  activationUrl: string;
}): EmailMessage {
  const { to, employerName, employeeName, activationUrl } = args;
  const employer = employerName || "Your employer";
  const subject = `${employer} invited you to your Trexure pay portal`;

  const text = [
    `Hi ${employeeName},`,
    ``,
    `${employer} set up your pay portal on Trexure, where you can see your own`,
    `payslips and pay history.`,
    ``,
    `Set your password here:`,
    activationUrl,
    ``,
    `This link is private — don't forward it. It expires in 7 days and works once.`,
    ``,
    `— Trexure`,
  ].join("\n");

  const html = [
    `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;color:#111">`,
    `<h2 style="margin:0 0 4px">Trexure</h2>`,
    `<p style="color:#555;margin:0 0 20px">Your pay portal is ready</p>`,
    `<p>Hi ${escapeHtml(employeeName)}, <strong>${escapeHtml(employer)}</strong> set up your pay portal, where you can see your own payslips and pay history.</p>`,
    `<p style="margin:24px 0">`,
    `<a href="${escapeHtml(activationUrl)}" style="background:#4f46e5;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;display:inline-block;font-weight:700">Set your password</a>`,
    `</p>`,
    `<p style="color:#555;font-size:14px">This link is private (don't forward it), expires in 7 days, and can be used once.</p>`,
    `</div>`,
  ].join("");

  return { to, subject, html, text };
}
