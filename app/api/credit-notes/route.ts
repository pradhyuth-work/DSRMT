import { NextResponse } from "next/server";
import { errorResponse, parseBody } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { creditNoteSchema } from "@/lib/validation";
import { createCreditNote, listCreditNotes, previewCreditNote } from "@/lib/credit-notes";

export const dynamic = "force-dynamic";

/** Credit notes, newest first. Admin only. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    return NextResponse.json(await listCreditNotes());
  } catch (err) {
    return errorResponse(err);
  }
}

/** Makes a credit note for goods returned against a bill; with preview: true only shows what it would do. */
export async function POST(req: Request) {
  try {
    const user = await authorize(req, ["admin"]);
    const { preview, ...input } = await parseBody(req, creditNoteSchema);
    return NextResponse.json(preview ? await previewCreditNote(input) : await createCreditNote(input, user));
  } catch (err) {
    return errorResponse(err);
  }
}
