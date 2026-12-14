import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { creditNotePrintHtml } from "@/lib/credit-note-doc";

export const dynamic = "force-dynamic";

/** Printable credit note: A5 sheet on the top half of an A4 page, like the invoice. Admin only. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, ["admin"]);
    const html = await creditNotePrintHtml((await params).id);
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
