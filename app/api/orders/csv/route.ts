import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { HttpError, csvResponse, errorResponse, toCsv } from "@/lib/api";
import { ALL_ROLES, authorize } from "@/lib/auth";
import { agentOrderScope, orderInclude, toOrderDTO } from "@/lib/orders";
import { formatMoney, splitOrderGst } from "@/lib/money";
import type { FulfilmentStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const STATUSES: FulfilmentStatus[] = ["PENDING", "BILLED", "DISPATCHED", "CANCELLED"];

/**
 * Downloads the currently-filtered orders list as CSV — same ?status= filter as GET
 * /api/orders (omit it for every status, matching the "All" chip). Agents only ever see
 * what the list view shows them.
 */
export async function GET(req: Request) {
  try {
    const user = await authorize(req, ALL_ROLES);
    const status = new URL(req.url).searchParams.get("status");
    if (status && !STATUSES.includes(status as FulfilmentStatus)) {
      throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}`);
    }

    const where: Prisma.InvoiceWhereInput = {
      fulfilmentStatus: (status as FulfilmentStatus | null) ?? undefined,
      ...(user.role === "agent" ? agentOrderScope(user.id) : {}),
    };
    const orders = await prisma.invoice.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: orderInclude,
    }).then((rows) => rows.map(toOrderDTO));

    const csv = toCsv(
      ["Date", "Bill #", "Outlet", "Staff", "Fulfilment", "Payment Status", "Scheme", "Item", "Quantity", "Basic Price", "GST", "Total", "Paid", "Balance"],
      orders.flatMap((o) => {
        const split = splitOrderGst(o.totalAmount, o.items);
        return o.items.map((i) => [
          new Date(o.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
          o.invoiceNumber ?? "Not billed",
          o.outletName,
          o.staffName,
          o.fulfilmentStatus,
          o.status,
          i.hasScheme ? "Scheme" : "No Scheme",
          i.productName,
          i.quantity,
          split ? formatMoney(split.basic) : "",
          split ? formatMoney(split.gst) : "",
          formatMoney(o.totalAmount),
          formatMoney(o.paidAmount),
          formatMoney(o.balanceDue),
        ]);
      }),
    );

    return csvResponse(csv, `orders-${status ?? "all"}.csv`);
  } catch (err) {
    return errorResponse(err);
  }
}
