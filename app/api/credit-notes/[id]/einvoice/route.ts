import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { buildCreditEinvoice, generateCreditIrn } from "@/lib/credit-note-einvoice";
import { listCreditNotes } from "@/lib/credit-notes";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The e-invoice JSON file for this credit note, for uploading by hand. Admin only. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, ["admin"]);
    const { note, doc } = await buildCreditEinvoice((await params).id);
    return new Response(JSON.stringify([doc], null, 2), { headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="${note.number}.json"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Generates the IRN through the GSP. A refusal is saved on the note and returned, not thrown. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await authorize(req, ["admin"]);
    const { id } = await params;
    await generateCreditIrn(id);
    return NextResponse.json((await listCreditNotes(id))[0]);
  } catch (e) {
    return errorResponse(e);
  }
}
