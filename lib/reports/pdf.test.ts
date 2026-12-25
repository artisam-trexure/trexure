import { describe, it, expect } from "vitest";
import { smallestLineGap } from "@/test/helpers/pdf-lines";
import { renderReportPdf, type ReportDoc } from "./pdf";

describe("renderReportPdf", () => {
  it("produces a non-trivial PDF buffer for a report with tables", async () => {
    const doc: ReportDoc = {
      title: "Reconciliation Statement",
      subtitle: "Tenant t1",
      summary: [
        { label: "Period", value: "2026-07-01 to 2026-07-31" },
        { label: "Settled payments", value: "2" },
      ],
      tables: [
        {
          heading: "Settled payments",
          columns: ["Date", "Counterparty", "Amount"],
          rows: [["2026-07-10", "Acme Vendor", "100 XLM"]],
        },
        { heading: "Exceptions", columns: ["Date", "Status"], rows: [] },
      ],
    };
    const pdf = await renderReportPdf(doc);
    expect(pdf).toBeInstanceOf(Buffer);
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(800);
  });

  it("does not print a wrapped value over the next row", async () => {
    const hash = "e7dfd414f014e67b2ef0ed7623d10262a1a1c695ef21dd8b0f0b292a5e106466";
    const pdf = await renderReportPdf({
      title: "Proof of Payment",
      tables: [
        { heading: "Legs", columns: ["Leg", "Status", "Ref"], rows: [["ONCHAIN", "CONFIRMED", hash], ["FIAT", "RECEIVED", "PH-BANK-1"]] },
        { heading: "Proof", columns: ["Field", "Value"], rows: [["Verify at", `https://stellar.expert/explorer/testnet/tx/${hash}`], ["Proof hash", `0x${hash}`]] },
      ],
    });
    expect(smallestLineGap(pdf)).toBeGreaterThanOrEqual(7.5); // the font size
  });
});
