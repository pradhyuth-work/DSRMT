import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { HttpError, errorResponse } from "@/lib/api";
import { ALL_ROLES, authorize } from "@/lib/auth";
import { billKey, billTokens } from "@/lib/bill-search";
import { agentOrderScope, orderInclude, toOrderDTO } from "@/lib/orders";
import type { FulfilmentStatus, OrderDTO } from "@/lib/types";

export const dynamic = "force-dynamic";

const STATUSES: FulfilmentStatus[] = ["PENDING", "BILLED", "DISPATCHED", "CANCELLED"];
const LIMIT = 200;

/**
 * Lists orders, newest first (?status=PENDING|BILLED|DISPATCHED|CANCELLED to filter;
 * ?bill=528 to look a bill number up across every order, not just the latest ones;
 * ?find= does the same by bill number or outlet name).
 * Admin and stock see every order; agents only see their own orders
 * for outlets on their route.
 */
export async function GET(req: Request) {
  try {
    const user = await authorize(req, ALL_ROLES);
    const params = new URL(req.url).searchParams;
    const status = params.get("status");
    const bill = (params.get("bill") ?? "").slice(0, 40);
    const find = (params.get("find") ?? "").trim().slice(0, 60);
    if (status && !STATUSES.includes(status as FulfilmentStatus)) {
      throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}`);
    }

    const billMatches = (text: string): Prisma.InvoiceWhereInput => ({ AND: billTokens(text).map((t) => ({ invoiceNumber: { contains: t, mode: "insensitive" as const } })) });
    const byOutlet: Prisma.InvoiceWhereInput = { outlet: { name: { contains: find, mode: "insensitive" } } };
    const where: Prisma.InvoiceWhereInput = {
      fulfilmentStatus: (status as FulfilmentStatus | null) ?? undefined,
      ...(user.role === "agent" ? agentOrderScope(user.id) : {}),
      ...(billKey(bill) ? billMatches(bill) : {}),
      ...(find ? { OR: billKey(find) ? [billMatches(find), byOutlet] : [byOutlet] } : {}),
    };
    const orders = await prisma.invoice.findMany({
      where,
      // Oldest first when working the pending queue; newest first otherwise.
      orderBy: { createdAt: status === "PENDING" ? "asc" : "desc" },
      take: LIMIT,
      include: orderInclude,
    });
    const body: OrderDTO[] = orders.map(toOrderDTO);
    return NextResponse.json(body);
  } catch (err) {
    return errorResponse(err);
  }
}
