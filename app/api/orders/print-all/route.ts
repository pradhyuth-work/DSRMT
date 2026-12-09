import { errorResponse, HttpError } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { invoiceSheets, printDocument } from "@/lib/invoice-print";

export const dynamic = "force-dynamic";

const MAX_INVOICES = 100;
const CONCURRENCY = 6;

/**
 * Many invoices in one print job, in the order given. Each A5 invoice sheet sits on the top half of its own
 * A4 page (bottom half left blank), the same layout as printing a single invoice.
 * Orders with no in-app GST invoice (billed outside, or cancelled before billing) are skipped. Admin only.
 */
export async function POST(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
    const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
    if (ids.length === 0) throw new HttpError(400, "No invoices to print");
    if (ids.length > MAX_INVOICES) throw new HttpError(400, `Print at most ${MAX_INVOICES} invoices at a time`);
    // Load several invoices at once (each is a few database round trips), keeping the order asked for.
    const loaded: (string[] | null)[] = new Array(ids.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const at = next++;
        try { loaded[at] = (await invoiceSheets(ids[at])).sheets; }
        catch (e) { if (!(e instanceof HttpError && (e.status === 404 || e.status === 409))) throw e; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker));
    const sheets = loaded.flatMap((x) => x ?? []);
    if (sheets.length === 0) throw new HttpError(409, "None of these orders has a GST invoice to print");
    return new Response(printDocument("Invoices", sheets), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
