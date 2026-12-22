import { describe, it, expect } from "vitest";
import {
  IntentAlreadyRecordedError,
  isAlreadyRecordedError,
  VERIFIER_ERROR_ALREADY_RECORDED,
} from "./contract-errors";
import { AppError } from "../http/problem";

// Shape of the text Soroban RPC returns when simulation hits a contract error.
const simulationFailure = (code: number) =>
  new Error(
    `HostError: Error(Contract, #${code})\n\nEvent log (newest first):\n   0: [Diagnostic Event] contract:CABC…, topics:[error, Error(Contract, #${code})], data:"escalating error to panic"`,
  );

describe("isAlreadyRecordedError (#287)", () => {
  it("matches the contract's AlreadyRecorded refusal", () => {
    expect(VERIFIER_ERROR_ALREADY_RECORDED).toBe(1);
    expect(isAlreadyRecordedError(simulationFailure(1))).toBe(true);
    expect(isAlreadyRecordedError("HostError: Error(Contract, #1)")).toBe(true);
  });

  it("does not match other contract errors, auth failures or network errors", () => {
    expect(isAlreadyRecordedError(simulationFailure(10))).toBe(false);
    expect(isAlreadyRecordedError(simulationFailure(2))).toBe(false);
    expect(isAlreadyRecordedError(new Error("HostError: Error(Auth, InvalidAction)"))).toBe(false);
    expect(isAlreadyRecordedError(new Error("fetch failed"))).toBe(false);
    expect(isAlreadyRecordedError(undefined)).toBe(false);
  });
});

describe("IntentAlreadyRecordedError", () => {
  it("is a non-retryable 409 AppError carrying the intent id", () => {
    const err = new IntentAlreadyRecordedError("intent_abc");
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(409);
    expect(err.title).toBe("Intent already recorded");
    expect(err.retryable).toBe(false);
    expect(err.intentId).toBe("intent_abc");
  });
});
