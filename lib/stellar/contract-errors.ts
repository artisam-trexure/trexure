/**
 * Typed refusals from the commitment-recorder contract (`zk/verifier`).
 *
 * Pure module (no `server-only`, no SDK import) so it can be unit-tested and
 * shared. The codes mirror `VerifierError` in `zk/verifier/src/lib.rs`; they are
 * part of the contract's public interface and are never renumbered.
 */
import { AppError } from "../http/problem";

/** `VerifierError::AlreadyRecorded` — the intent_id is already on-chain (#287). */
export const VERIFIER_ERROR_ALREADY_RECORDED = 1;

/**
 * The contract refused to record an intent a second time. Deterministic: a
 * retry with the same intent_id can never succeed, so callers must not retry
 * and must not create a payment row for it. Surfaces as a 409 problem.
 */
export class IntentAlreadyRecordedError extends AppError {
  readonly intentId: string;
  readonly retryable = false;

  constructor(intentId: string) {
    super(
      409,
      "Intent already recorded",
      "This payment intent is already recorded on-chain, so it was not submitted again. No new payment was created.",
    );
    this.name = "IntentAlreadyRecordedError";
    this.intentId = intentId;
  }
}

/**
 * Whether an error from simulating `shielded_transfer` is the
 * contract's `AlreadyRecorded` refusal. Soroban reports contract errors as
 * `Error(Contract, #<code>)` in the simulation text. A transaction that passes
 * simulation and then fails on-chain is not covered: its result carries no code.
 */
export function isAlreadyRecordedError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return new RegExp(`Error\\(Contract, #${VERIFIER_ERROR_ALREADY_RECORDED}\\)`).test(text);
}
