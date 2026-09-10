import { z } from "zod";

/** Payroll run preview payload (#232). */
export const previewRunSchema = z
  .object({
    periodStart: z.coerce.date(),
    periodEnd: z.coerce.date(),
    payDate: z.coerce.date(),
    /** Recompute an existing DRAFT rather than creating another one. */
    runId: z.string().max(64).optional(),
  })
  .strict();

export type PreviewRunInput = z.infer<typeof previewRunSchema>;
