import { z } from "zod";
import { SOURCE_ASSETS } from "./payments";

export const loginFormSchema = z
  .object({
    username: z.string().min(1, "Username is required").max(64),
    password: z.string().min(1, "Password is required").max(256),
  })
  .strict();

export const createPaymentFormSchema = z
  .object({
    recipientRef: z.string().min(1, "Recipient is required").max(128),
    amount: z
      .string()
      .regex(/^\d+(\.\d+)?$/, { error: "Amount must be a positive decimal", abort: true })
      .regex(/^\d+(\.\d{1,7})?$/, "Amount can have at most 7 decimal places"),
    sourceAsset: z.enum(SOURCE_ASSETS, "Choose USDC or XLM"),
    targetCurrency: z.string().min(3).max(8),
    anchorId: z.string().min(1, "Anchor is required"),
    memo: z.string().max(64).optional(),
  })
  .strict();

export type LoginInput = z.infer<typeof loginFormSchema>;
export type CreatePaymentInput = z.infer<typeof createPaymentFormSchema>;
