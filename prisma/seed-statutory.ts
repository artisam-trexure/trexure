import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { seedPhStatutoryRuleSets } from "../lib/payroll/statutory/seed-rule-sets";

/**
 * Load the PH statutory schedules, and nothing else. Payroll refuses to compute
 * without them, so `scripts/release.sh` runs this on every deploy: it is
 * reference data that belongs with the code, unlike the demo data in seed.ts.
 * Safe to repeat (upserts on jurisdiction, kind and effective date).
 */
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
try {
  console.log(`Statutory rule sets: ${await seedPhStatutoryRuleSets(prisma)} (PH)`);
} finally {
  await prisma.$disconnect();
}
