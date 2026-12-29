import "server-only";
import PDFDocument from "pdfkit";

const PLUM = "#8E44AD";
const GOLD = "#D4AF37";
const INK = "#1A1025";
const MUTED = "#5B4A70";

/** `heading` starts a section, kept on one page with its next `keep` points; `link` makes the value clickable. */
type Line = { label: string; value: string; link?: string } | { heading: string; keep: number };

/**
 * Render a §6.4 receipt object to PDF bytes. Brand colors are applied as raw hex
 * here because PDF output has no Tailwind theme — this is the one allowed place
 * to use hex, scoped to PDF rendering only. Uses pdfkit core fonts (no font files
 * to bundle in the Railway build).
 */
export function renderReceiptPdf(receipt: Record<string, unknown>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 56 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const r = receipt as Record<string, any>;

    // Header band — wordmark + Payment Confirmed
    doc.rect(0, 0, doc.page.width, 8).fill(PLUM);
    doc.fillColor(INK).fontSize(22).text("Trexure", 56, 40);
    doc.fillColor(GOLD).fontSize(11).text("PAYMENT CONFIRMED", 56, 70);

    // Settled total (gold = value/settlement)
    const dest = r.amounts?.destination ?? {};
    doc.fillColor(MUTED).fontSize(10).text("TOTAL SETTLED", 56, 110);
    doc.fillColor(PLUM).fontSize(28).text(`${dest.currency ?? ""} ${dest.value ?? ""}`, 56, 124);

    // The Mock Anchor pays nobody and uses a fixed rate; a real provider drops the labels.
    const simulated = r.fiat?.provider === "mock-anchor";
    const demo = (text: string) => (simulated ? `${text} - demo rate` : text);
    const s = r.settlement;
    if (simulated) doc.fillColor(MUTED).fontSize(9).text("Simulated bank payout, at a demo rate", 56, 156);

    const lines: Line[] = [
      { label: "Receipt ID", value: String(r.id ?? "") },
      { label: "Payment ID", value: String(r.paymentId ?? "") },
      { label: "Status", value: String(r.status ?? "") },
      { label: "Created", value: String(r.created ?? "") },
      { label: "Corridor", value: `${r.corridor?.from ?? ""} -> ${r.corridor?.to ?? ""}` },
      { label: "Source", value: `${r.amounts?.source?.currency ?? ""} ${r.amounts?.source?.value ?? ""}` },
      { label: "Destination", value: `${dest.currency ?? ""} ${dest.value ?? ""}` },
      { label: "FX rate", value: demo(`${r.fx?.rate ?? ""} (as of ${r.fx?.asOf ?? ""})`) },
      { label: "Network fee", value: r.fees?.network ? `${r.fees.network} (estimate)` : "" },
      { label: "Anchor fee", value: String(r.fees?.anchor ?? "") },
      { label: "Platform fee", value: String(r.fees?.platform ?? "") },
      { label: s ? "Payout slippage" : "Slippage", value: String(r.slippage ?? "") },
      { label: s ? "Commitment record" : "On-chain tx", value: String(r.onchain?.txHash ?? "") },
      { label: "Ledger", value: String(r.onchain?.ledger ?? "") },
      { label: "Proof hash", value: String(r.onchain?.proofHash ?? "") },
      { label: "Asset", value: String(r.onchain?.asset ?? "") },
      { label: "Fiat provider", value: String(r.fiat?.provider ?? "") },
      { label: "Fiat reference", value: String(r.fiat?.reference ?? "") },
      { label: "Bank reference", value: String(r.fiat?.bankRef ?? "") },
      // #324: the exchange that moved the USDC, apart from the commitment record above.
      ...(s
        ? [
            { heading: "Settlement on Stellar", keep: 190 },
            { label: "Settlement tx", value: String(s.txHash), link: String(s.explorerUrl) },
            { label: "Settlement ledger", value: String(s.ledger) },
            { label: "Sent", value: `${s.amountSent} ${s.sendAsset}` },
            { label: "Expected", value: `${s.amountExpected} ${s.receiveAsset}` },
            { label: "Minimum", value: `${s.minReceived} ${s.receiveAsset}` },
            { label: "Received", value: `${s.amountReceived} ${s.receiveAsset}` },
            { label: "Rate", value: `1 ${s.sendAsset} = ${s.rate} ${s.receiveAsset}` },
            { label: "Settlement slippage", value: `${(Number(s.slippage) * 100).toFixed(2)}%` },
          ]
        : []),
      // Treasury Float Yield (#161 P4) — only when the payment earned yield.
      ...(r.yield
        ? [
            ...(s ? [{ heading: "Treasury yield", keep: 44 }] : []),
            { label: "Yield asset", value: `${r.yield.asset ?? ""} (${r.yield.status ?? ""})` },
            { label: "Yield principal", value: String(r.yield.principal ?? "") },
            { label: "Yield accrued", value: String(r.yield.accrued ?? "") },
            { label: "Yield platform fee", value: `${r.yield.platformFee ?? ""} (${r.yield.feeBps ?? "0"} bps)` },
            { label: "Yield net to tenant", value: String(r.yield.netYield ?? "") },
            { label: "Yield swap slippage", value: String(r.yield.slippage ?? "") },
            { label: "Yield sweep-in tx", value: String(r.yield.sweepInTx ?? "") },
            { label: "Yield sweep-out tx", value: String(r.yield.sweepOutTx ?? "") },
          ]
        : []),
      ...(s ? [{ heading: "Privacy", keep: 44 }] : []), // ends the sections above
      { label: "Shielded", value: String(r.privacy?.shielded ?? "") },
      { label: "View key disclosed", value: String(r.privacy?.viewKeyDisclosed ?? "") },
    ];

    let y = 175;
    const bottom = doc.page.height - 78; // above the footer
    for (const ln of lines) {
      const isHeading = "heading" in ln;
      doc.font("Courier").fontSize(11);
      const height = isHeading ? 26 : Math.max(22, doc.heightOfString(ln.value, { width: 320 }) + 8); // hashes wrap
      if (y + height + (isHeading ? ln.keep : 0) > bottom) {
        doc.addPage();
        y = 56;
      }
      doc.font("Helvetica");
      if (isHeading) {
        doc.fillColor(PLUM).fontSize(12).text(ln.heading, 56, y + 6);
      } else {
        doc.fillColor(MUTED).fontSize(9).text(ln.label.toUpperCase(), 56, y);
        doc
          .fillColor(ln.link ? PLUM : INK)
          .fontSize(11)
          .font("Courier")
          .text(ln.value, 200, y, { width: 320, link: ln.link, underline: Boolean(ln.link) });
      }
      y += height;
    }
    doc.font("Helvetica");

    doc.fillColor(MUTED).fontSize(8).text("Secured by Enclave Protocol", 56, doc.page.height - 70); // inside the margin, or pdfkit adds a page
    doc.end();
  });
}
