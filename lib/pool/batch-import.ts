/**
 * Bulk-import parser for the batch disbursement form (#192, part of #187).
 *
 * Pure and client-safe (no `server-only`, no Prisma) so `BatchRail` can call it
 * to turn pasted CSV/TSV into rows. This only shapes the rows; the authoritative
 * validation stays server-side in `poolBatchSchema` (ref 1–200, positive xlm
 * amount ≤ 10000/≤7dp, optional email, ≤ 50 receivers).
 *
 * Documented column order: `ref, amount, email` (email optional). Fields may be
 * comma- or tab-separated. Blank lines, an optional header row, and lines
 * without a ref or a positive numeric amount are skipped and counted.
 */
export type ImportedRecipient = { ref: string; amount: string; email: string };
export type ImportResult = { rows: ImportedRecipient[]; skipped: number };

/** Default cap — matches `poolBatchSchema.receivers.max(50)`. */
export const BATCH_IMPORT_MAX = 50;

function isPositiveNumber(s: string): boolean {
  const n = Number(s);
  return s !== "" && Number.isFinite(n) && n > 0;
}

export function parseBatchRecipients(text: string, opts?: { max?: number }): ImportResult {
  const max = opts?.max ?? BATCH_IMPORT_MAX;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);

  const rows: ImportedRecipient[] = [];
  let skipped = 0;

  lines.forEach((line, idx) => {
    if (rows.length >= max) {
      skipped += 1;
      return;
    }
    const [ref = "", amount = "", email = ""] = line.split(/[\t,]/).map((p) => p.trim());

    // Skip a leading header row (e.g. "ref,amount,email") without counting it as
    // a malformed data line: the first of several lines whose amount column is
    // non-numeric. A lone malformed line still counts as skipped below.
    if (idx === 0 && lines.length > 1 && ref && !isPositiveNumber(amount)) return;

    if (!ref || !isPositiveNumber(amount)) {
      skipped += 1;
      return;
    }
    rows.push({ ref, amount, email });
  });

  return { rows, skipped };
}
