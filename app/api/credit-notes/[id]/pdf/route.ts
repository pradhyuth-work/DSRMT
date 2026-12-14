import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { creditNotePdf } from "@/lib/credit-note-doc";

export const dynamic = "force-dynamic";

/** The credit note as a PDF file (MTC-3.pdf). Admin only. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, ["admin"]);
    const { name, pdf } = await creditNotePdf((await params).id);
    return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
