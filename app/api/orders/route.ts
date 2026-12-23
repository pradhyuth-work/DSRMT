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
/** Finished orders (dispatched / cancelled) sent with the list. Open ones are never cut off. */
const CLOSED_LIMIT = 200;
const FIND_LIMIT = 200;
const OPEN: FulfilmentStatus[] = ["PENDING", "BILLED"];

/**
 * Lists orders, newest first (?status=PENDING|BILLED|DISPATCHED|CANCELLED to filter).
 * Every open order (pending or billed) is always included, however old; only finished orders are
 * limited to the latest ones. Two lookups go through every order, so an older bill can still be
 * reached: ?bill=528 by bill number, ?find= by bill number or outlet name.
 * Admin and stock see every order; agents only see their own orders
 * for outlets on their route.
 */
export async function GET(req: Request) {
  try {
    const user = await authorize(req, ALL_ROLES);
    const params = new URL(req.url).searchParams;
    const status = params.get("status") as FulfilmentStatus | null;
    if (status && !STATUSES.includes(status)) {
      throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}`);
    }
    const scope: Prisma.InvoiceWhereInput = user.role === "agent" ? agentOrderScope(user.id) : {};
    const list = (where: Prisma.InvoiceWhereInput, take?: number, order: "asc" | "desc" = "desc") =>
      prisma.invoice.findMany({ where: { AND: [scope, where] }, orderBy: { createdAt: order }, take, include: orderInclude });

    const bill = (params.get("bill") ?? "").slice(0, 40);
    const find = (params.get("find") ?? "").trim().slice(0, 60);
    const billMatches = (text: string): Prisma.InvoiceWhereInput => ({ AND: billTokens(text).map((t) => ({ invoiceNumber: { contains: t, mode: "insensitive" as const } })) });
    let orders;
    if (billKey(bill)) {
      orders = await list({ fulfilmentStatus: status ?? undefined, ...billMatches(bill) }, FIND_LIMIT);
    } else if (find) {
      const byOutlet: Prisma.InvoiceWhereInput = { outlet: { name: { contains: find, mode: "insensitive" } } };
      orders = await list({ fulfilmentStatus: status ?? undefined, OR: billKey(find) ? [billMatches(find), byOutlet] : [byOutlet] }, FIND_LIMIT);
    } else if (status) {
      // Oldest first when working the pending queue; newest first otherwise.
      orders = await list({ fulfilmentStatus: status }, OPEN.includes(status) ? undefined : CLOSED_LIMIT, status === "PENDING" ? "asc" : "desc");
    } else {
      const [open, closed] = await Promise.all([
        list({ fulfilmentStatus: { in: OPEN } }),
        list({ fulfilmentStatus: { notIn: OPEN } }, CLOSED_LIMIT),
      ]);
      orders = [...open, ...closed].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }
    const body: OrderDTO[] = orders.map(toOrderDTO);
    return NextResponse.json(body);
  } catch (err) {
    return errorResponse(err);
  }
}
