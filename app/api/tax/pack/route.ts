import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { buildGstPack } from "@/lib/gst-pack";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The month's whole GST submission pack as one ZIP (b2b, b2cs, docs, hsn, sales register, ITC). Admin only. ?month=YYYY-MM */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const month = new URL(req.url).searchParams.get("month") ?? "";
    const bytes = await buildGstPack(month, new URL(req.url).origin);
    return new Response(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, {
      headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="GST-pack-${month}.zip"` },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
