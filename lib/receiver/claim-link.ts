import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/log";
import { getEmailProvider } from "@/lib/email/provider";
import { buildClaimEmail } from "@/lib/email/templates";

/**
 * Emailed claim links (#81, follow-up to batch epic #80). For an off-platform
 * receiver, the batch send emails a signed one-time link — never the raw note.
 *
 * The note is stored encrypted under a key DERIVED FROM the raw link token; the
 * token lives only in the email (we persist just its sha256 for lookup), so a DB
 * read alone can't recover the note.
 *
 * The token is the ONLY credential (#184): a recipient who has never signed up
 * opens the emailed link and cashes out. That is deliberate — the link is a
 * 256-bit bearer secret, single-payment scoped, and 14-day bounded, and the
 * whole point of the recipient surface is that no account stands between a
 * contractor and their pay. Everything a link holder can reach is bound to the
 * one payment behind that token (`authorizeClaimLink` → `paymentId`), so a leaked
 * link exposes exactly that payout and nothing else — no tenant data, no other
 * recipients.
 */

const LINK_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
const KEY_CONTEXT = "trexure-claimlink-v1:";
const TAG_LEN = 16;

const asBytes = (b: Buffer): Uint8Array<ArrayBuffer> => b as unknown as Uint8Array<ArrayBuffer>;
const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
const deriveKey = (token: string): Buffer => createHash("sha256").update(KEY_CONTEXT + token).digest();

function gcmEncrypt(plaintext: Buffer, key: Buffer): { ciphertext: Buffer; nonce: Buffer } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext: Buffer.concat([enc, cipher.getAuthTag()]), nonce };
}

function gcmDecrypt(ciphertext: Buffer, nonce: Buffer, key: Buffer): Buffer {
  const enc = ciphertext.subarray(0, ciphertext.length - TAG_LEN);
  const tag = ciphertext.subarray(ciphertext.length - TAG_LEN);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

/** `${APP_URL}/claim/access?t=<token>` — the CTA target in the email. */
export function buildClaimAccessUrl(token: string): string {
  return `${env.APP_URL.replace(/\/$/, "")}/claim/access?t=${token}`;
}

/**
 * Create (or refresh) the claim link for a disbursement and return the raw
 * token. Idempotent per payment via the `@@unique([paymentId])` — a re-send
 * rotates the token (old email links stop working, which is the safer default).
 */
export async function createClaimLink(paymentId: string, note: string, email: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const { ciphertext, nonce } = gcmEncrypt(Buffer.from(note, "utf8"), deriveKey(token));
  const expiresAt = new Date(Date.now() + LINK_TTL_MS);
  const data = {
    tokenHash: hashToken(token),
    encryptedNote: asBytes(ciphertext),
    noteNonce: asBytes(nonce),
    email,
    expiresAt,
    sentAt: null,
    providerRef: null,
    revealedAt: null,
  };
  await prisma.claimLink.upsert({
    where: { paymentId },
    create: { paymentId, ...data },
    update: data,
  });
  return token;
}

export type RevealedClaim = {
  note: string;
  payment: { id: string; sourceAmount: string; sourceAsset: string; status: string; payerName: string };
};

export type ClaimGrant = {
  /** The one payment this link authorizes a claim against. */
  paymentId: string;
  /** Address the link was mailed to — the recipient's identity for audit/log. */
  email: string;
  /**
   * Existing `Receiver` persona for that email, when one exists. Null for a
   * recipient who never signed up — the link-only path (#184) that lets them
   * cash out anyway; the claim then settles with a null `Payment.receiverId`.
   */
  receiverId: string | null;
};

/**
 * Authorize a claim submission with nothing but the emailed link token (#184).
 *
 * Returns null when the token is unknown or expired — the caller MUST treat that
 * as 401 and must bind the resulting `paymentId` to whatever the claimant
 * submits, so holding one link can never claim a different payment.
 */
export async function authorizeClaimLink(token: string): Promise<ClaimGrant | null> {
  if (!token) return null;
  const link = await prisma.claimLink.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { paymentId: true, email: true, expiresAt: true },
  });
  if (!link) return null;
  if (link.expiresAt.getTime() <= Date.now()) return null;

  const receiver = await prisma.receiver.findUnique({
    where: { email: link.email },
    select: { id: true },
  });
  return { paymentId: link.paymentId, email: link.email, receiverId: receiver?.id ?? null };
}

/**
 * Reveal the note behind a claim link. Returns null when the token is unknown,
 * expired, or fails authenticated decryption (tampered ciphertext). The token IS
 * the credential — holding it is what authorizes the reveal (#184), and it only
 * ever unlocks the single payment it was minted for.
 */
export async function revealClaimLink(token: string): Promise<RevealedClaim | null> {
  if (!token) return null;
  const link = await prisma.claimLink.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      encryptedNote: true,
      noteNonce: true,
      expiresAt: true,
      payment: {
        select: {
          id: true,
          sourceAmount: true,
          sourceAsset: true,
          status: true,
          tenant: { select: { name: true } },
        },
      },
    },
  });
  if (!link) return null;
  if (link.expiresAt.getTime() <= Date.now()) return null;

  let note: string;
  try {
    note = gcmDecrypt(Buffer.from(link.encryptedNote), Buffer.from(link.noteNonce), deriveKey(token)).toString("utf8");
  } catch {
    return null; // tampered ciphertext / wrong key — fail closed
  }

  await prisma.claimLink.updateMany({
    where: { tokenHash: hashToken(token), revealedAt: null },
    data: { revealedAt: new Date() },
  });

  return {
    note,
    payment: {
      id: link.payment.id,
      sourceAmount: link.payment.sourceAmount.toString(),
      sourceAsset: link.payment.sourceAsset,
      status: link.payment.status,
      payerName: link.payment.tenant.name,
    },
  };
}

/**
 * Email a receiver their claim link (#81). Creates the link, sends via the
 * configured provider, and records send status. Never throws — a delivery
 * failure returns false so the batch's disbursement still succeeds.
 */
export async function emailClaimLink(args: {
  paymentId: string;
  note: string;
  email: string;
  payerName: string;
  amount: string;
  asset: string;
}): Promise<boolean> {
  try {
    const token = await createClaimLink(args.paymentId, args.note, args.email);
    const msg = buildClaimEmail({
      to: args.email,
      payerName: args.payerName,
      amount: args.amount,
      asset: args.asset,
      claimUrl: buildClaimAccessUrl(token),
    });
    const res = await getEmailProvider().send(msg);
    await prisma.claimLink.update({
      where: { paymentId: args.paymentId },
      data: { sentAt: new Date(), providerRef: res.id },
    });
    return true;
  } catch (err) {
    logger.warn({ err, paymentId: args.paymentId }, "claim email send failed");
    return false;
  }
}
