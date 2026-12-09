import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { invoiceSheets, printDocument } from "@/lib/invoice-print";

export const dynamic = "force-dynamic";

/**
 * Printable A5 tax invoice (HTML) for a bill made in the app. The client fetches it with the
 * bearer token and opens it in a new window to print or save as PDF.
 * Bills written outside the app have no GST invoice, so there is nothing to print for them.
 * Admin only (Billing mode).
 *
 * The A5 sheet is fed into the printer in landscape (long edge across), so each invoice page is
 * turned once and placed on the top 210 x 148 mm of an A4 print page, which is where that sheet is.
 * An A5 print page is only 148 mm wide and would cut the invoice in half.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, ["admin"]);
    const { id } = await params;
    const { invoiceNumber, sheets } = await invoiceSheets(id);
    return new Response(printDocument(invoiceNumber, sheets), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
