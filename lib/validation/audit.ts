import { z } from "zod";

/**
 * Activity feed query (#226). Read-only and tenant-scoped; the tenant never
 * comes from the query string, always from the session.
 */
export const listAuditQuerySchema = z
  .object({
    /** Filter by actor — a `User.id` within the caller's own tenant. */
    actor: z.string().max(64).optional(),
    /** Exact action name, e.g. "team.invitation.create". */
    action: z.string().max(64).optional(),
    cursor: z.string().max(64).optional(),
    // Clamp (not reject) an over-large limit, matching listPaymentsQuerySchema.
    limit: z.coerce.number().int().min(1).transform((n) => Math.min(n, 100)).default(25),
  })
  .strict();

export type ListAuditQuery = z.infer<typeof listAuditQuerySchema>;
