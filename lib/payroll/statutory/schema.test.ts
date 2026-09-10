import { describe, it, expect } from "vitest";

import { PH_RULE_SETS } from "./ph-rule-sets";
import { parseRules, safeParseRules } from "./schema";
import {
  readPercentageBounded,
  readProgressive,
  readBracketTable,
  RuleGapError,
  type PercentageBoundedRules,
} from "./shapes";

/**
 * The rule-set validator (#229).
 *
 * Each case here is a row that the readers would happily compute a plausible,
 * wrong number from — the whole reason parsing happens at the boundary. The
 * assertion is always the same shape: the malformed row is rejected, and the
 * arithmetic never sees it.
 */

const PHILHEALTH_OK: PercentageBoundedRules = {
  salaryFloor: 1_000_000,
  salaryCeiling: 10_000_000,
  employeeRateTiers: [{ upTo: null, rateBp: 250 }],
  employerRateBp: 250,
};

describe("statutory rule parsing", () => {
  it("accepts every seeded PH rule set", () => {
    for (const set of PH_RULE_SETS) {
      expect(() => parseRules(set.shape, set.rules)).not.toThrow();
    }
  });

  it("rejects an absent salaryCeiling, which would silently skip the clamp", () => {
    const { salaryCeiling: _omitted, ...noCeiling } = PHILHEALTH_OK;

    // What the unvalidated row would have produced: `basis > undefined` is
    // NaN-false, so a ₱150,000 salary contributes 2.5% of the full amount —
    // ₱3,750 instead of the capped ₱2,500, 50% over, with nothing raised.
    const unclamped = readPercentageBounded(noCeiling as PercentageBoundedRules, 15_000_000);
    expect(unclamped.employee).toBe(375_000);

    expect(safeParseRules("PERCENTAGE_BOUNDED", noCeiling).success).toBe(false);
  });

  it("rejects an absent salaryFloor for the same reason, under-contributing", () => {
    const { salaryFloor: _omitted, ...noFloor } = PHILHEALTH_OK;
    expect(safeParseRules("PERCENTAGE_BOUNDED", noFloor).success).toBe(false);
  });

  it("accepts an explicit null bound — 'no ceiling' is a real answer", () => {
    expect(() => parseRules("PERCENTAGE_BOUNDED", { ...PHILHEALTH_OK, salaryCeiling: null })).not.toThrow();
  });

  it("rejects a gap between two bracket-table rows", () => {
    const withGap = {
      basis: "TOTAL_COMPENSATION",
      brackets: [
        { compensationFrom: 0, compensationTo: 99_999, msc: 100_000, employee: 5_000, employer: 10_000, employerEc: 1_000 },
        // …100_000 is missing: nothing covers ₱1,000.00 exactly.
        { compensationFrom: 100_001, compensationTo: null, msc: 200_000, employee: 10_000, employer: 20_000, employerEc: 3_000 },
      ],
    };
    expect(safeParseRules("BRACKET_TABLE", withGap).success).toBe(false);
  });

  it("rejects a bracket table that does not start at 0", () => {
    const floored = {
      basis: "TOTAL_COMPENSATION",
      brackets: [
        { compensationFrom: 50_000, compensationTo: null, msc: 100_000, employee: 5_000, employer: 10_000, employerEc: 1_000 },
      ],
    };
    expect(safeParseRules("BRACKET_TABLE", floored).success).toBe(false);
  });

  it("rejects a gap in a progressive table, which would otherwise read as no tax", () => {
    const withGap = {
      period: "ANNUAL",
      brackets: [
        { from: 0, to: 4_999_999, baseTax: 0, rateBp: 0 },
        { from: 6_000_000, to: null, baseTax: 0, rateBp: 1_500 },
      ],
    };
    expect(safeParseRules("PROGRESSIVE", withGap).success).toBe(false);
  });

  it("rejects a rate tier table whose last tier is not open upward", () => {
    const capped = { ...PHILHEALTH_OK, employeeRateTiers: [{ upTo: 100_000, rateBp: 250 }] };
    expect(safeParseRules("PERCENTAGE_BOUNDED", capped).success).toBe(false);
  });

  it("rejects a float rate — every rate on this path is basis points", () => {
    const floatRate = { ...PHILHEALTH_OK, employerRateBp: 2.5 };
    expect(safeParseRules("PERCENTAGE_BOUNDED", floatRate).success).toBe(false);
  });

  it("rejects misordered rate tiers, which shadow the tier they should follow", () => {
    // "1% to ₱1,500, 2% above, 3% above ₱3,000" written out of order. The reader
    // is first-match, so the 1% tier is unreachable and a ₱1,000 earner pays 2%.
    const misordered = {
      ...PHILHEALTH_OK,
      salaryFloor: null, // Pag-IBIG-shaped: no floor, so ₱1,000 is its own basis
      employeeRateTiers: [
        { upTo: 300_000, rateBp: 200 },
        { upTo: 150_000, rateBp: 100 },
        { upTo: null, rateBp: 300 },
      ],
    };

    const wrongRate = readPercentageBounded(misordered as PercentageBoundedRules, 100_000);
    expect(wrongRate.employee).toBe(2_000); // ₱20.00 where the row means ₱10.00

    expect(safeParseRules("PERCENTAGE_BOUNDED", misordered).success).toBe(false);
  });

  it("rejects a second open-upward tier, which is dead code", () => {
    const twoOpen = {
      ...PHILHEALTH_OK,
      employeeRateTiers: [
        { upTo: null, rateBp: 100 },
        { upTo: null, rateBp: 200 },
      ],
    };
    expect(safeParseRules("PERCENTAGE_BOUNDED", twoOpen).success).toBe(false);
  });

  it("accepts strictly ascending tiers", () => {
    const ascending = {
      ...PHILHEALTH_OK,
      employeeRateTiers: [
        { upTo: 150_000, rateBp: 100 },
        { upTo: 300_000, rateBp: 200 },
        { upTo: null, rateBp: 300 },
      ],
    };
    expect(safeParseRules("PERCENTAGE_BOUNDED", ascending).success).toBe(true);
  });

  it("rejects a floor above the ceiling, which flattens every earner onto one basis", () => {
    const inverted = { ...PHILHEALTH_OK, salaryFloor: 10_000_000, salaryCeiling: 1_000_000 };

    // Floor then ceiling, unconditionally: everyone collapses to the ceiling.
    for (const comp of [500_000, 10_000_000, 500_000_000]) {
      expect(readPercentageBounded(inverted as PercentageBoundedRules, comp).basis).toBe(1_000_000);
    }

    expect(safeParseRules("PERCENTAGE_BOUNDED", inverted).success).toBe(false);
  });

  it("rejects a stale pre-rename key rather than silently stripping it", () => {
    // This branch renamed `rate` → `rateBp`. A half-migrated hand-written row —
    // the new key present, the old one left behind — should say so, not parse.
    const halfMigrated = { ...PHILHEALTH_OK, employerRate: 0.025 };
    expect(safeParseRules("PERCENTAGE_BOUNDED", halfMigrated).success).toBe(false);
  });

  it("rejects rules parsed against the wrong shape", () => {
    expect(safeParseRules("PROGRESSIVE", PHILHEALTH_OK).success).toBe(false);
  });
});

describe("the readers refuse to guess", () => {
  it("throws rather than charging the lowest bracket for an uncovered compensation", () => {
    const table = {
      basis: "TOTAL_COMPENSATION" as const,
      brackets: [
        { compensationFrom: 100_000, compensationTo: null, msc: 100_000, employee: 5_000, employer: 10_000, employerEc: 1_000 },
      ],
    };
    expect(() => readBracketTable(table, 50_000)).toThrow(RuleGapError);
  });

  it("throws rather than returning zero tax for an uncovered income", () => {
    const table = {
      period: "ANNUAL" as const,
      brackets: [{ from: 6_000_000, to: null, baseTax: 0, rateBp: 1_500 }],
    };
    expect(() => readProgressive(table, 1_000_000)).toThrow(RuleGapError);
  });

  it("still treats zero and negative taxable income as a real answer", () => {
    const table = {
      period: "ANNUAL" as const,
      brackets: [{ from: 0, to: null, baseTax: 0, rateBp: 1_500 }],
    };
    expect(readProgressive(table, 0)).toBe(0);
    expect(readProgressive(table, -100)).toBe(0);
  });
});
