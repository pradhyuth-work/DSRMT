import { errorResponse } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { assertAgentOrder } from "@/lib/orders";
import { authorize, ALL_ROLES } from "@/lib/auth";
import { loadInvoiceView } from "@/lib/invoice-view";
import { invoiceLayout } from "@/lib/invoice-pdf";

export const dynamic = "force-dynamic";

/**
 * Drawing instructions for the A5 tax invoice; the browser paints them on a canvas and saves a PNG
 * named after the invoice number. Open to every role — an agent only gets their own bills, for outlets on their route.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await authorize(req, ALL_ROLES);
    const { id } = await params;
    const v = await loadInvoiceView(id);
    if (user.role === "agent") await assertAgentOrder(prisma, user.id, id);
    const name = v.invoiceNumber.replace(/[^A-Za-z0-9]+/g, "-");
    return Response.json({ name, ...invoiceLayout(v) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
