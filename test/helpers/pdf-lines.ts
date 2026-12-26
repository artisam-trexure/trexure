import { inflateSync } from "node:zlib";

/** The baselines of the text lines at each x position, per page content stream, top to bottom. */
function baselines(pdf: Buffer): number[][] {
  const columns: number[][] = [];
  let from = 0;
  for (;;) {
    const start = pdf.indexOf("stream\n", from);
    if (start < 0) return columns;
    const end = pdf.indexOf("endstream", start);
    from = end + 9;
    let content: string;
    try {
      content = inflateSync(pdf.subarray(start + 7, end)).toString("latin1");
    } catch {
      continue; // not a compressed content stream
    }
    const byX = new Map<string, number[]>();
    for (const [, x, y] of content.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm/g)) {
      byX.set(x!, [...(byX.get(x!) ?? []), Number(y)]);
    }
    columns.push(...[...byX.values()].map((ys) => ys.sort((a, b) => b - a)));
  }
}

/** The smallest distance between two lines of text in the same column. */
export function smallestLineGap(pdf: Buffer): number {
  return Math.min(...baselines(pdf).flatMap((ys) => ys.slice(1).map((y, i) => ys[i]! - y)));
}
