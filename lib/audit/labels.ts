/** Audit actions the Activity page shows in plain words; the others keep their name. */
const LABELS: Record<string, string> = {
  "payment.commitment_mismatch": "On-chain record does not match the payment",
};

export const actionLabel = (action: string): string => LABELS[action] ?? action;
