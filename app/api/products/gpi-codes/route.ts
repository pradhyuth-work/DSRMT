import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { errorResponse } from "@/lib/api";
import { authorize } from "@/lib/auth";
import { listGpiCodes } from "@/lib/gpi-codes";
import type { GpiCodeDTO } from "@/lib/types";

export const dynamic = "force-dynamic";

/** GPI codes saved with products added from purchase bills, for reading the next bill. Admin only. */
export async function GET(req: Request) {
  try {
    await authorize(req, ["admin"]);
    const body: GpiCodeDTO[] = (await listGpiCodes(prisma)).map(({ code, product, sticksPerPack }) => ({ code, product, sticksPerPack }));
    return NextResponse.json(body);
  } catch (err) {
    return errorResponse(err);
  }
}
