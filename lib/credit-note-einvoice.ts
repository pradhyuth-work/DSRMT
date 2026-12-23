// IRN for a credit note to a GSTIN buyer. It is the bill's own e-invoice document with the returned lines,
// type CRN, pointing back at the invoice (or invoices) the goods were on. The result is kept on the credit note, apart from the bill's IRN.
import { prisma } from "@/lib/prisma";
import { HttpError } from "@/lib/api";
import { buildEinvoice, einvoiceInclude } from "@/lib/einvoice";
import { gspConfig, gspPost } from "@/lib/gstin-client";
import { str } from "@/lib/gsp-parse";
import { irpDocNumber } from "@/lib/invoice-series";
import { requireCreditNotes } from "@/lib/credit-notes";
import { billsByItem, billsOf } from "@/lib/credit-ready";
import { ist } from "@/lib/invoice-view";

export async function buildCreditEinvoice(id: string) {
  await requireCreditNotes();
  const n = await prisma.creditNote.findUnique({
    where: { id },
    include: { invoice: { include: einvoiceInclude }, items: { include: { product: true }, orderBy: { id: "asc" } } },
  });
  if (!n) throw new HttpError(404, "Credit note not found");
  if (!n.buyerGstin) throw new HttpError(400, "This shop has no GSTIN (B2C), so no e-invoice is needed");
  const bills = billsOf(n.items, await billsByItem(n.items.map((i) => i.invoiceItemId)));
  // Goods from bills on different tax types: if any line's tax rests on MRP, the note is built the MRP way (gap shown as discount).
  const gap = n.items.reduce((s, i) => s + i.taxable + i.taxAmt, 0) - n.totalAmount;
  const source = {
    ...n.invoice,
    invoiceNumber: n.number,
    billedAt: n.noteDate,
    totalAmount: n.totalAmount,
    fulfilmentStatus: "DISPATCHED",
    taxMode: gap > 1 ? "MRP" : n.invoice.taxMode,
    billedOutside: false,
    vehicleNo: null,
    items: n.items,
  } as unknown as Parameters<typeof buildEinvoice>[0];
  const built = buildEinvoice(source);
  if (!built.json) throw new HttpError(400, built.errors.join("; "));
  const doc = built.json as Record<string, unknown> & { DocDtls: { Typ: string; No: string; Dt: string } };
  delete doc.EwbDtls;
  doc.DocDtls.Typ = "CRN";
  // The reference is optional on the portal. A hand-typed bill number it would refuse is left out rather than failing the note.
  const refs = (bills.length ? bills : [n.invoice])
    .map((b) => ({ InvNo: irpDocNumber(b.invoiceNumber!), InvDt: ist(b.billedAt ?? b.createdAt, false).replace(/-/g, "/") }))
    .filter((r) => /^[A-Za-z1-9][A-Za-z0-9/-]{0,15}$/.test(r.InvNo));
  if (refs.length) doc.RefDtls = { PrecDocDtls: refs };
  return { note: n, doc };
}

export async function generateCreditIrn(id: string) {
  const config = gspConfig();
  if (!config.ready) throw new HttpError(503, config.problem!);
  const { note, doc } = await buildCreditEinvoice(id);
  // Claim the note first so two taps can't send it twice; a claim older than two minutes is treated as dead.
  const claim = await prisma.creditNote.updateMany({
    where: {
      id: note.id,
      AND: [
        { OR: [{ irnStatus: { not: "GENERATED" } }, ...(config.testMode ? [] : [{ irnTest: true }])] },
        { OR: [{ irnStatus: { not: "SENDING" } }, { irnSentAt: { lt: new Date(Date.now() - 120_000) } }] },
      ],
    },
    data: { irnStatus: "SENDING", irnSentAt: new Date(), irnTest: config.testMode, irnError: null, irn: null, ackNo: null, ackDate: null, qrImage: null },
  });
  if (claim.count === 0) throw new HttpError(409, "This credit note already has an IRN or is being sent right now");
  const reply = await gspPost("/v1/einvoice", config.testMode, { txn_type: "CDN", payload: doc });
  if (reply.kind !== "ok") {
    await prisma.creditNote.update({ where: { id }, data: { irnStatus: reply.kind === "rejected" ? "FAILED" : "UNKNOWN", irnError: reply.message } });
    return;
  }
  const d = reply.data;
  const irn = str(d.irn);
  await prisma.creditNote.update({
    where: { id },
    data: irn
      ? { irnStatus: "GENERATED", irn, ackNo: str(d.ack_no), ackDate: str(d.ack_date), qrImage: str(d.qr_code_image) }
      : { irnStatus: "UNKNOWN", irnError: "The GSP replied without an IRN" },
  });
}
