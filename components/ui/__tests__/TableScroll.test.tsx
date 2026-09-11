// @vitest-environment jsdom
import { afterEach, describe, it, expect } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { TableScroll } from "../TableScroll";

// vitest globals:false disables Testing Library's automatic cleanup.
afterEach(cleanup);

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "node_modules" ? [] : tsxFiles(p);
    return name.endsWith(".tsx") && !name.includes(".test.") ? [p] : [];
  });
}

describe("TableScroll (#255)", () => {
  it("renders a horizontal scroll container around its children", () => {
    render(
      <TableScroll>
        <table>
          <tbody>
            <tr>
              <td>cell</td>
            </tr>
          </tbody>
        </table>
      </TableScroll>,
    );
    const wrapper = document.querySelector("table")?.parentElement;
    expect(wrapper?.className).toContain("overflow-x-auto");
    expect(wrapper?.className).toContain("trx-scroll");
  });

  it("wraps every <table> in the app layer so no screen regresses to clipped columns", () => {
    // Cards use `overflow-hidden` to clip rounded corners; a bare <table> inside one
    // has its trailing columns cut off (unreachable) on a phone. Nest in TableScroll.
    const offenders: string[] = [];
    for (const file of [...tsxFiles("app"), ...tsxFiles("components")]) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!/^\s*<table\b/.test(line)) return;
        const prev = lines.slice(Math.max(0, i - 2), i).join("\n");
        if (!prev.includes("<TableScroll")) offenders.push(`${file}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
