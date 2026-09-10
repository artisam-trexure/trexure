import "server-only";

import { prisma } from "@/lib/db";
import { verifyPassword, getDummyHash } from "@/lib/auth/password";

/**
 * Employee credential verification (#233).
 *
 * Shared by the API route and the login server action so there is exactly one
 * definition of what counts as a valid employee login — two copies of an auth
 * check is two chances for one of them to drift into being lenient.
 *
 * Every failure is indistinguishable to the caller: unknown email, wrong
 * password, never activated and terminated all return null, and an unknown
 * email still pays the argon2 cost so the timing does not answer either.
 *
 * ON_LEAVE is NOT a failure — an employee on leave is still employed and still
 * has payslips to read. Only TERMINATED loses access, and the same rule is
 * applied identically in `getEmployeeSession` and `setEmploymentStatus`.
 */
export type VerifiedEmployee = {
  employeeUserId: string;
  employeeId: string;
  tenantId: string;
};

export async function verifyEmployeeCredentials(
  email: string,
  password: string,
): Promise<VerifiedEmployee | null> {
  // `email` is unique per TENANT, not globally: the same person can be an
  // employee of two workspaces with two separate passwords. Whichever hash
  // verifies decides which account is being logged into.
  const candidates = await prisma.employeeUser.findMany({
    where: { email, passwordHash: { not: null } },
    include: { employee: { select: { status: true } } },
  });

  if (candidates.length === 0) {
    await verifyPassword(await getDummyHash(), password);
    return null;
  }

  for (const candidate of candidates) {
    if (!(await verifyPassword(candidate.passwordHash!, password))) continue;
    // A terminated employee is skipped, not returned on. Someone employed by
    // two workspaces with the same password at both, terminated at one, must
    // still be able to sign into the one that still employs them — and which
    // candidate comes first is only row order. They get the same null as a
    // wrong password if NO candidate works, so this gives away nothing.
    if (candidate.employee.status === "TERMINATED") continue;
    return {
      employeeUserId: candidate.id,
      employeeId: candidate.employeeId,
      tenantId: candidate.tenantId,
    };
  }
  return null;
}
