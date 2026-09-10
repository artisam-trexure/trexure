import { z } from "zod";

/**
 * Team invitations (#227). An ADMIN may only ever hand out a TENANT role — the
 * platform-operator flag is not in this enum and can never be granted here.
 */
export const invitableRoleSchema = z.enum(["ADMIN", "FINANCE", "HR", "VIEWER"]);

export const createInvitationSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    role: invitableRoleSchema,
  })
  .strict();

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

export const acceptInvitationSchema = z
  .object({
    // The credential rides in the BODY, never an ambient cookie — that's what
    // makes this endpoint CSRF-exempt by construction (same reasoning as the
    // claim-token path in app/api/claim/route.ts).
    token: z.string().min(20).max(512),
    username: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[a-zA-Z0-9._-]+$/, "Username may only contain letters, digits, dot, dash, underscore"),
    // Same password policy as signup / the admin console.
    password: z.string().min(12).max(256),
  })
  .strict();

export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;

export const updateMemberSchema = z
  .object({
    role: invitableRoleSchema.optional(),
    /**
     * `true` deactivates (revoking every session; the row itself is kept for
     * audit), `false` reactivates. Deliberately symmetric — an admin who
     * deactivates the wrong member must be able to undo it from the product,
     * not with a manual UPDATE against production.
     */
    deactivate: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.role !== undefined || v.deactivate !== undefined, {
    message: "Provide a role or deactivate.",
  });

export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;
