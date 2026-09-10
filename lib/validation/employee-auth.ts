import { z } from "zod";

/**
 * Employee-portal auth payloads (#233).
 *
 * The password policy matches the workspace's (`signupSchema`): 12 characters
 * minimum. An employee's portal holds their pay history, so there is no reason
 * to hold it to a weaker bar than their employer's staff account.
 */

export const employeeLoginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(1).max(256),
  })
  .strict();

export type EmployeeLoginInput = z.infer<typeof employeeLoginSchema>;

export const employeeActivateSchema = z
  .object({
    token: z.string().min(1).max(256),
    password: z.string().min(12).max(256),
  })
  .strict();

export type EmployeeActivateInput = z.infer<typeof employeeActivateSchema>;
