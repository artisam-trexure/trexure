import { describe, it, expect } from "vitest";

import { parseBatchRecipients, BATCH_IMPORT_MAX } from "./batch-import";

describe("parseBatchRecipients (#192)", () => {
  it("parses comma-separated ref, amount, email rows", () => {
    const { rows, skipped } = parseBatchRecipients(
      "Alice, 10, alice@example.com\nBob, 5\nCarol, 12.5, carol@example.com",
    );
    expect(skipped).toBe(0);
    expect(rows).toEqual([
      { ref: "Alice", amount: "10", email: "alice@example.com" },
      { ref: "Bob", amount: "5", email: "" },
      { ref: "Carol", amount: "12.5", email: "carol@example.com" },
    ]);
  });

  it("accepts tab-separated rows too", () => {
    const { rows } = parseBatchRecipients("Alice\t10\talice@example.com");
    expect(rows).toEqual([{ ref: "Alice", amount: "10", email: "alice@example.com" }]);
  });

  it("skips a leading header row without counting it", () => {
    const { rows, skipped } = parseBatchRecipients("ref,amount,email\nAlice,10,a@b.com");
    expect(skipped).toBe(0);
    expect(rows).toEqual([{ ref: "Alice", amount: "10", email: "a@b.com" }]);
  });

  it("skips blank lines and rows with a missing/non-positive amount, counting them", () => {
    const { rows, skipped } = parseBatchRecipients("Alice,10\n\nBob,\nCarol,-3\nDave,abc\nErin,7");
    expect(rows.map((r) => r.ref)).toEqual(["Alice", "Erin"]);
    expect(skipped).toBe(3); // Bob (empty), Carol (negative), Dave (non-numeric); blank line ignored
  });

  it("counts a lone malformed line as skipped (not treated as a header)", () => {
    const { rows, skipped } = parseBatchRecipients("Alice,abc");
    expect(rows).toEqual([]);
    expect(skipped).toBe(1);
  });

  it("caps at the max and counts the overflow as skipped", () => {
    const many = Array.from({ length: BATCH_IMPORT_MAX + 5 }, (_, i) => `R${i},1`).join("\n");
    const { rows, skipped } = parseBatchRecipients(many);
    expect(rows).toHaveLength(BATCH_IMPORT_MAX);
    expect(skipped).toBe(5);
  });

  it("respects a custom max", () => {
    const { rows, skipped } = parseBatchRecipients("A,1\nB,2\nC,3", { max: 2 });
    expect(rows.map((r) => r.ref)).toEqual(["A", "B"]);
    expect(skipped).toBe(1);
  });
});
