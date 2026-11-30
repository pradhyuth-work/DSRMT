import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import type { SupplierDTO } from "@/lib/types";

export const dynamic = "force-dynamic";

/** The supplier master, A-Z — built up automatically as bills are inwarded (see POST
 * /api/products/bulk-receive). Admin only, same as inwarding itself. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const rows = await prisma.supplier.findMany({ orderBy: { name: "asc" } });
    const body: SupplierDTO[] = rows.map((s) => ({ id: s.id, name: s.name, gstin: s.gstin }));
    return NextResponse.json(body);
  } catch (err) {
    return errorResponse(err);
  }
}
