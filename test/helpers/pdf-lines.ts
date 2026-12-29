import { inflateSync } from "node:zlib";

/** The page content streams, decompressed. */
function contents(pdf: Buffer): string[] {
  const found: string[] = [];
  let from = 0;
  for (;;) {
    const start = pdf.indexOf("stream\n", from);
    if (start < 0) return found;
    const end = pdf.indexOf("endstream", start);
    from = end + 9;
    try {
      found.push(inflateSync(pdf.subarray(start + 7, end)).toString("latin1"));
    } catch {
      // not a compressed content stream
    }
  }
}

/** The baselines of the text lines at each x position, per page, top to bottom. */
function baselines(pdf: Buffer): number[][] {
  return contents(pdf).flatMap((content) => {
    const byX = new Map<string, number[]>();
    for (const [, x, y] of content.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) Tm/g)) {
      byX.set(x!, [...(byX.get(x!) ?? []), Number(y)]);
    }
    return [...byX.values()].map((ys) => ys.sort((a, b) => b - a));
  });
}

/** The printed lines of text, in the order they were written. */
export function textLines(pdf: Buffer): string[] {
  return contents(pdf).flatMap((content) =>
    [...content.matchAll(/\[([^\]]*)\] TJ/g)].map(([, parts]) =>
      [...parts!.matchAll(/<([0-9a-f]*)>/g)].map(([, hex]) => Buffer.from(hex!, "hex").toString("latin1")).join(""),
    ),
  );
}

/** The smallest distance between two lines of text in the same column. */
export function smallestLineGap(pdf: Buffer): number {
  return Math.min(...baselines(pdf).flatMap((ys) => ys.slice(1).map((y, i) => ys[i]! - y)));
}
