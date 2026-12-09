import { errorResponse, HttpError } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { invoiceSheets, printDocument } from "@/lib/invoice-print";

export const dynamic = "force-dynamic";

const MAX_INVOICES = 100;

/**
 * Many invoices in one print job, in the order given. Each A5 invoice sheet is placed two to an A4 page
 * (top half and bottom half), so the A4 sheets fed to the printer are cut in half afterwards.
 * Orders with no in-app GST invoice (billed outside, or cancelled before billing) are skipped. Admin only.
 */
export async function POST(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
    const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
    if (ids.length === 0) throw new HttpError(400, "No invoices to print");
    if (ids.length > MAX_INVOICES) throw new HttpError(400, `Print at most ${MAX_INVOICES} invoices at a time`);
    const sheets: string[] = [];
    for (const id of ids) {
      try { sheets.push(...(await invoiceSheets(id)).sheets); }
      catch (e) { if (!(e instanceof HttpError && (e.status === 404 || e.status === 409))) throw e; }
    }
    if (sheets.length === 0) throw new HttpError(409, "None of these orders has a GST invoice to print");
    return new Response(printDocument("Invoices", sheets, true), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
