import { Prisma } from "@/lib/generated/prisma/client";

/**
 * Payslip presentation helpers (#245).
 *
 * Shared by the portal pages and the PDF so a figure reads identically in both.
 * No `server-only`: the pages that use these are server components today, but a
 * formatting helper has no business being unimportable from a client one.
 */

/** `"45000"` → `"₱45,000.00"`. Grouped, always two decimals. */
export function peso(value: string): string {
  const d = new Prisma.Decimal(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const [whole, frac = "00"] = d.toFixed(2).split(".");
  const sign = whole!.startsWith("-") ? "-" : "";
  const digits = sign ? whole!.slice(1) : whole!;
  return `${sign}₱${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${frac}`;
}

/** An ISO instant as a plain date — payslip periods are days, not moments. */
export const day = (iso: string): string => iso.slice(0, 10);
