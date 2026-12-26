import { z } from "zod";
import { GPI_CODE } from "./purchase";
import type {
  AdjustStockInput,
  CreateAgentIssueInput,
  RecordAgentPaymentInput,
  SettleAgentInput,
  BillOrderInput,
  BounceChequeInput,
  BulkAdjustInput,
  BulkOutletInput,
  BulkRateInput,
  BulkReceiveInput,
  PurchaseUpdateInput,
  ChangeProductCodeInput,
  CorrectBalanceInput,
  CreatePaymentInput,
  CreateProductInput,
  EinvoiceSetupInput,
  SetInvoiceSeriesInput,
  ReverseBillInput,
  PosBillInput,
  CreateRouteInput,
  CreateSaleInput,
  CreateStaffInput,
  DispatchBulkInput,
  HideOutletInput,
  LoginInput,
  ResetPinInput,
  RestockInput,
  ToggleAllSchemesInput,
  ToggleSchemeInput,
  UpdateOrderInput,
  UpdateOutletInput,
  UpdateProductInput,
  UpdateRouteInput,
  UpdateStaffInput,
} from "./types";

const money = z.coerce.number().finite().nonnegative();
const id = z.string().trim().min(1);
// UPI is deliberately excluded — it's kept in the DB enum for historical rows only.
const paymentMethod = z.enum(["CASH", "CHEQUE", "NET_BANKING", "VOUCHER", "SCHEME"]);
const role = z.enum(["admin", "stock", "agent"]);
const saleItems = z
  .array(z.object({ productId: id, quantity: z.coerce.number().int().positive(), hasScheme: z.boolean().default(false) }))
  .min(1, "Add at least one item");
const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{3,32}$/, "Username must be 3–32 characters: letters, numbers, dot, dash or underscore");
const pin = z
  .string()
  .regex(/^\d+$/, "PIN must contain only digits")
  .min(4, "PIN must be at least 4 digits")
  .max(8, "PIN must be at most 8 digits");
const personName = z.string().trim().min(1, "Name is required").max(80);
const phone = z.string().trim().max(20);
const address = z.string().trim().max(240);
// GSTIN is 15 alphanumeric characters; not validating the internal structure (state code,
// PAN, checksum, …) since real-world entries vary — just enough to catch obvious typos.
// An empty string means "no GST on file" and is treated the same as omitting it.
const gstNumber = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? null : v),
  z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9A-Z]{15}$/, "GST number must be 15 characters")
    .nullable()
    .optional(),
);
const productCode = z.coerce.number().int().positive();
const dateStr = z.string().trim().min(1).pipe(z.coerce.date());
// A ledger balance can legitimately be negative (an outlet in credit), unlike `money`.
const signedMoney = z.coerce.number().finite();
const supplierRef = z.string().trim().max(120).optional();

export const loginSchema = z.object({
  username: z.string().trim().min(1, "Username is required"),
  pin: z.string().min(1, "PIN is required"),
}) satisfies z.ZodType<LoginInput, z.ZodTypeDef, unknown>;

export const createSaleSchema = z.object({
  outletId: id,
  staffId: id.optional(),
  items: saleItems,
  paidAmount: money.default(0),
  paymentMethod: paymentMethod.default("CASH"),
  notes: z.string().trim().max(500).optional(),
}) satisfies z.ZodType<CreateSaleInput, z.ZodTypeDef, unknown>;

export const updateOrderSchema = z
  .object({ outletId: id.optional(), items: saleItems.optional() })
  .refine((v) => v.outletId !== undefined || v.items !== undefined, "Nothing to update") satisfies z.ZodType<
  UpdateOrderInput,
  z.ZodTypeDef,
  unknown
>;

// The physical bill-book number, copied in by hand — free text (not every book uses plain
// digits), but bounded so it can't be pasted-in garbage. `amount` is the bill-book total,
// also copied in by hand — becomes the order's totalAmount from here on (see the route).
const shipToSchema = z.object({
  name: z.string().trim().max(100).optional(),
  address: z.string().trim().min(1, "Enter the ship-to address").max(100),
  city: z.string().trim().min(3, "Enter the ship-to city").max(50),
  pincode: z.string().trim().regex(/^[0-9]{6}$/, "Ship-to pincode must be 6 digits"),
  state: z.string().trim().regex(/^[0-9]{2}$/, "Choose the ship-to state"),
});

export const billOrderSchema = z
  .object({
    invoiceNumber: z.string().trim().min(1, "Enter the bill number").max(40).optional(),
    amount: money.positive("Enter the bill amount").optional(),
    vehicleNo: z.string().trim().max(20).optional(),
    shipTo: shipToSchema.optional(),
  })
  .refine((v) => v.invoiceNumber === undefined || v.amount !== undefined, {
    message: "Enter the bill amount",
    path: ["amount"],
  }) satisfies z.ZodType<BillOrderInput, z.ZodTypeDef, unknown>;

export const posBillSchema = z
  .object({
    outletId: id.optional(),
    newOutlet: z
      .object({
        name: z.string().trim().min(1, "Enter the outlet name").max(120),
        gstNumber,
        address: address.optional(),
        city: z.string().trim().max(50).optional(),
        pincode: z.string().trim().regex(/^[0-9]{6}$/, "Pincode must be 6 digits").optional(),
        phone: phone.optional(),
      })
      .optional(),
    placeOfSupply: z.string().trim().regex(/^[0-9]{2}$/, "Choose a state").optional(),
    taxMode: z.enum(["MRP", "INCLUSIVE", "EXCLUSIVE"]),
    shipTo: shipToSchema.optional(),
    items: z
      .array(
        z.object({
          productId: id,
          quantity: z.coerce.number().int().positive("Quantity must be above 0"),
          price: money,
          taxMode: z.enum(["MRP", "INCLUSIVE", "EXCLUSIVE"]).optional(),
          mrp: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().positive("MRP must be above 0").nullable()).optional(),
        }),
      )
      .min(1, "Add at least one item")
      .max(100),
  })
  .refine((v) => (v.outletId ? 1 : 0) + (v.newOutlet ? 1 : 0) === 1, { message: "Choose an outlet or enter a new one", path: ["outletId"] }) satisfies z.ZodType<
  PosBillInput,
  z.ZodTypeDef,
  unknown
>;

export const reverseBillSchema = z.object({
  reason: z.string().trim().min(1, "Choose a reason").max(120),
  returnToPending: z.boolean(),
  reuseNumber: z.boolean(),
  force: z.boolean().optional(),
  confirm: z.string().trim().min(1, "Type the invoice number to confirm").max(40),
}) satisfies z.ZodType<ReverseBillInput, z.ZodTypeDef, unknown>;

const ewbFields = {
  vehicleNo: z.string().trim().max(20).optional(),
  distance: z.coerce.number().int("Distance must be whole km").min(0).max(4000).optional(),
};
export const ewayBillSchema = z.object(ewbFields);
export const generateEinvoiceSchema = z.object({
  /** null = IRN only. */
  ewayBill: z.object(ewbFields).nullable(),
});
export const cancelEinvoiceSchema = z.object({
  reason: z.enum(["1", "2", "3", "4"]),
  remark: z.string().trim().min(3, "Write a short remark").max(100),
  confirm: z.string().trim().min(1, "Type the invoice number to confirm").max(40),
});

export const setInvoiceSeriesSchema = z.object({
  next: z.coerce.number().int("Whole number").positive("Enter a number above 0").max(99_999_999),
}) satisfies z.ZodType<SetInvoiceSeriesInput, z.ZodTypeDef, unknown>;

const optText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable());
export const einvoiceSetupSchema = z.object({
  products: z
    .array(
      z.object({
        id,
        hsnCode: z.preprocess(
          (v) => (typeof v === "string" && v.trim() === "" ? null : v),
          z.string().trim().regex(/^[0-9]{4,8}$/, "HSN must be 4–8 digits").nullable(),
        ),
        gstRate: z.coerce.number().min(0).max(100),
        mrp: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().positive("MRP must be above 0").nullable()),
        uqc: z.string().trim().toUpperCase().min(2).max(8),
        taxMode: z.enum(["MRP", "INCLUSIVE", "EXCLUSIVE"]).optional(),
      }),
    )
    .max(500)
    .optional(),
  outlets: z
    .array(
      z.object({
        id,
        pincode: z.preprocess(
          (v) => (typeof v === "string" && v.trim() === "" ? null : v),
          z.string().trim().regex(/^[0-9]{6}$/, "Pincode must be 6 digits").nullable(),
        ),
        city: optText(50),
      }),
    )
    .max(1000)
    .optional(),
}) satisfies z.ZodType<EinvoiceSetupInput, z.ZodTypeDef, unknown>;

export const dispatchBulkSchema = z.object({
  orderIds: z.array(id).min(1, "Select at least one order").max(100, "At most 100 orders at once"),
}) satisfies z.ZodType<DispatchBulkInput, z.ZodTypeDef, unknown>;

export const toggleSchemeSchema = z.object({ productId: id, hasScheme: z.boolean() }) satisfies z.ZodType<
  ToggleSchemeInput,
  z.ZodTypeDef,
  unknown
>;

// CHEQUE, NET_BANKING and VOUCHER all collect one or more entries (reference + date + amount)
// instead of a single flat amount — a bank transfer or voucher can arrive in several slips
// just like several cheques can settle one payment.
const MULTI_ENTRY_METHODS = new Set(["CHEQUE", "NET_BANKING", "VOUCHER"]);

export const createPaymentSchema = z.object({
  outletId: id,
  // Optional for admins (defaults to themselves); ignored for the stock role, which can
  // only ever attribute a payment to itself.
  staffId: id.optional(),
  amount: money.positive("Amount must be greater than zero").optional(),
  paymentMethod,
  entries: z
    .array(
      z.object({
        reference: z.string().trim().min(1, "Reference number is required").max(40),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date is required"),
        amount: money.positive("Entry amount must be greater than zero"),
      }),
    )
    .max(50)
    .optional(),
  notes: z.string().trim().max(500).optional(),
}).superRefine((v, ctx) => {
  if (MULTI_ENTRY_METHODS.has(v.paymentMethod)) {
    if (!v.entries?.length) ctx.addIssue({ code: "custom", path: ["entries"], message: "Add at least one entry" });
  } else if (v.amount === undefined) {
    ctx.addIssue({ code: "custom", path: ["amount"], message: "Amount must be greater than zero" });
  }
}) satisfies z.ZodType<CreatePaymentInput, z.ZodTypeDef, unknown>;

export const createProductSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  unitPrice: money.positive("Price must be greater than zero"),
  stockQty: z.coerce.number().int().nonnegative().default(0),
  productCode: productCode.optional(),
}) satisfies z.ZodType<CreateProductInput, z.ZodTypeDef, unknown>;

const productName = z.string().trim().min(1, "Product name is required").max(120);

const newPurchaseProductSchema = z.object({
  name: productName,
  unitPrice: money.positive("Selling price must be greater than zero"),
  mrp: money.positive("A new product needs its MRP"),
  hsnCode: z.string().trim().regex(/^\d{4,8}$/, "HSN must be 4 to 8 digits"),
  gpiCode: z.string().trim().toUpperCase().regex(GPI_CODE, "The GPI code is CIG and 7 digits, as on the bill").optional(),
});

const bulkReceiveRowSchema = z.object({
  name: productName,
  newProduct: newPurchaseProductSchema.optional(),
  quantity: z.coerce.number().finite().positive("Quantity must be more than zero"),
  unit: z.enum(["M", "PACK", "PCS"]),
  total: z.coerce.number().finite().positive("Price must be greater than zero"),
  sticksPerPack: z.coerce.number().int().min(1, "Sticks per pack is required").max(1000),
  hsnCode: z.string().trim().regex(/^\d{4,8}$/, "HSN must be 4 to 8 digits"),
  gstRate: z.coerce.number().finite().min(0).max(100),
  mrp: money.positive("MRP must be greater than zero").optional(),
});

export const bulkReceiveSchema = z.object({
  supplierName: z.string().trim().min(1, "Supplier name is required").max(120),
  supplierGstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[0-9A-Z]{13}$/, "Supplier GSTIN must be 15 characters, starting with the state code"),
  invoiceNo: z.string().trim().toUpperCase().min(1, "Supplier invoice number is required").max(40),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invoice date is required"),
  priceMode: z.enum(["MRP", "INCLUSIVE", "EXCLUSIVE"]),
  rows: z.array(bulkReceiveRowSchema).min(1, "Add at least one row").max(500, "At most 500 rows per upload"),
}) satisfies z.ZodType<BulkReceiveInput, z.ZodTypeDef, unknown>;

export const purchaseUpdateSchema = z.object({
  supplierName: z.string().trim().min(1, "Supplier name is required").max(120),
  supplierGstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[0-9A-Z]{13}$/, "Supplier GSTIN must be 15 characters, starting with the state code"),
  invoiceNo: z.string().trim().toUpperCase().min(1, "Supplier invoice number is required").max(40),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invoice date is required"),
  priceMode: z.enum(["MRP", "INCLUSIVE", "EXCLUSIVE"]),
  knownLineIds: z.array(z.string().min(1)).max(500),
  lines: z.array(z.object({
    id: z.string().min(1).optional(),
    productId: z.string().min(1).optional(),
    newProduct: newPurchaseProductSchema.optional(),
    sticksPerPack: z.coerce.number().int().positive().optional(),
    quantity: z.coerce.number().finite().positive("Quantity must be more than zero"),
    unit: z.enum(["M", "PACK", "PCS"]),
    total: z.coerce.number().finite().positive("Price must be greater than zero"),
    gstRate: z.coerce.number().finite().min(0).max(100),
    mrp: money.positive("MRP must be greater than zero").optional(),
  }).refine((l) => !!l.productId !== !!l.newProduct, "Pick a product on every line")).min(1).max(500),
}) satisfies z.ZodType<PurchaseUpdateInput, z.ZodTypeDef, unknown>;

const bulkRateRowSchema = z.object({
  name: productName,
  unitPrice: money.positive("Price must be greater than zero"),
});

export const bulkRateSchema = z.object({
  rows: z.array(bulkRateRowSchema).min(1, "Add at least one row").max(500, "At most 500 rows per upload"),
}) satisfies z.ZodType<BulkRateInput, z.ZodTypeDef, unknown>;

const bulkAdjustRowSchema = z.object({
  name: productName,
  change: z.coerce
    .number()
    .int("Change must be a whole number")
    .refine((n) => n !== 0, "Change cannot be zero"),
  reason: z.string().trim().min(3, "Give a reason for the adjustment").max(200),
});

export const bulkAdjustSchema = z.object({
  rows: z.array(bulkAdjustRowSchema).min(1, "Add at least one row").max(500, "At most 500 rows per upload"),
}) satisfies z.ZodType<BulkAdjustInput, z.ZodTypeDef, unknown>;

export const changeProductCodeSchema = z.object({ newCode: productCode }) satisfies z.ZodType<
  ChangeProductCodeInput,
  z.ZodTypeDef,
  unknown
>;

// An empty string clears the scheme price (back to null / no scheme set).
const schemePrice = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? null : v),
  money.positive("Scheme price must be greater than zero").nullable().optional(),
);

export const updateProductSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120).optional(),
    unitPrice: money.positive("Price must be greater than zero").optional(),
    schemePrice,
    schemeActive: z.boolean().optional(),
    hsnCode: z.string().trim().max(20).nullable().optional(),
    mrp: z.number().positive().nullable().optional(),
    gstRate: z.number().min(0).max(100).optional(),
    uqc: z.string().trim().min(1).max(10).optional(),
    taxMode: z.enum(["MRP", "INCLUSIVE", "EXCLUSIVE"]).optional(),
  })
  .refine(
    (v) => Object.values(v).some((x) => x !== undefined),
    "Nothing to update",
  ) satisfies z.ZodType<UpdateProductInput, z.ZodTypeDef, unknown>;

export const toggleAllSchemesSchema = z.object({
  active: z.boolean(),
}) satisfies z.ZodType<ToggleAllSchemesInput, z.ZodTypeDef, unknown>;

export const restockSchema = z.object({
  quantity: z.coerce.number().int().positive("Quantity must be at least 1"),
  reason: z.string().trim().max(200).optional(),
  supplierRef,
}) satisfies z.ZodType<RestockInput, z.ZodTypeDef, unknown>;

export const adjustStockSchema = z.object({
  change: z.coerce
    .number()
    .int("Change must be a whole number")
    .refine((n) => n !== 0, "Change cannot be zero"),
  reason: z.string().trim().min(3, "Give a reason for the adjustment").max(200),
}) satisfies z.ZodType<AdjustStockInput, z.ZodTypeDef, unknown>;

/** Stored as billing uses it: capitals, no spaces or dashes. "" means none. */
const staffVehicle = z
  .string()
  .transform((v) => v.replace(/[^A-Za-z0-9]/g, "").toUpperCase())
  .refine((v) => v === "" || (v.length >= 7 && v.length <= 12), "Enter the full vehicle number, e.g. KA01AB1234");

export const createStaffSchema = z.object({
  name: personName,
  phone: phone.default(""),
  username,
  pin,
  role,
  vehicleNo: staffVehicle.optional(),
}) satisfies z.ZodType<CreateStaffInput, z.ZodTypeDef, unknown>;

export const updateStaffSchema = z.object({
  name: personName.optional(),
  phone: phone.optional(),
  username: username.optional(),
  role: role.optional(),
  active: z.boolean().optional(),
  vehicleNo: staffVehicle.optional(),
}) satisfies z.ZodType<UpdateStaffInput, z.ZodTypeDef, unknown>;

export const resetPinSchema = z.object({ pin }) satisfies z.ZodType<
  ResetPinInput,
  z.ZodTypeDef,
  unknown
>;

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

export const updateOutletSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120).optional(),
    phone: phone.optional(),
    address: address.optional(),
    gstNumber,
    pincode: z
      .preprocess(
        (v) => (typeof v === "string" && v.trim() === "" ? null : v),
        z.string().trim().regex(/^[0-9]{6}$/, "Pincode must be 6 digits").nullable(),
      )
      .optional(),
    city: z.preprocess(blankToNull, z.string().trim().max(50).nullable()).optional(),
    billingAddress: z.preprocess(blankToNull, z.string().trim().max(100).nullable()).optional(),
    billingCity: z.preprocess(blankToNull, z.string().trim().min(3, "Enter the billing city").max(50).nullable()).optional(),
    billingPincode: z.preprocess(blankToNull, z.string().trim().regex(/^[0-9]{6}$/, "Billing pincode must be 6 digits").nullable()).optional(),
    routeId: id.nullable().optional(),
  })
  .refine(
    (v) => v.name !== undefined || v.phone !== undefined || v.address !== undefined || v.gstNumber !== undefined || v.pincode !== undefined || v.city !== undefined || v.billingAddress !== undefined || v.billingCity !== undefined || v.billingPincode !== undefined || v.routeId !== undefined,
    "Nothing to update",
  ) satisfies z.ZodType<UpdateOutletInput, z.ZodTypeDef, unknown>;

export const hideOutletSchema = z.object({ hidden: z.boolean() }) satisfies z.ZodType<HideOutletInput, z.ZodTypeDef, unknown>;

export const correctBalanceSchema = z
  .object({
    mode: z.enum(["set", "adjust"]),
    value: signedMoney,
    reason: z.string().trim().min(1, "A reason is required for a balance correction").max(200),
  })
  .refine((v) => v.mode !== "adjust" || v.value !== 0, {
    message: "Enter a non-zero amount to adjust by",
    path: ["value"],
  }) satisfies z.ZodType<CorrectBalanceInput, z.ZodTypeDef, unknown>;

const bulkOutletRowSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  phone: z.string().trim().max(20).optional(),
  address: z.string().trim().max(240).optional(),
  gstNumber: z
    .string()
    .trim()
    .toUpperCase()
    .optional()
    .refine((v) => !v || /^[0-9A-Z]{15}$/.test(v), "GST number must be 15 characters"),
  pincode: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || /^[0-9]{6}$/.test(v), "Pincode must be 6 digits"),
  routeName: z.string().trim().max(120).optional(),
});

export const bulkOutletSchema = z.object({
  rows: z.array(bulkOutletRowSchema).min(1, "Add at least one row").max(500, "At most 500 rows per upload"),
}) satisfies z.ZodType<BulkOutletInput, z.ZodTypeDef, unknown>;

export const createRouteSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  agentId: id.nullable(),
}) satisfies z.ZodType<CreateRouteInput, z.ZodTypeDef, unknown>;

export const updateRouteSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120).optional(),
    agentId: id.nullable().optional(),
  })
  .refine((v) => v.name !== undefined || v.agentId !== undefined, "Nothing to update") satisfies z.ZodType<
  UpdateRouteInput,
  z.ZodTypeDef,
  unknown
>;

/** Flag a cheque as bounced. The reason is optional. */
export const bounceChequeSchema = z.object({
  reason: z.string().trim().max(200, "Reason is too long").optional(),
  /** Left out = the standard charge; 0 = no charge. */
  charge: z.number().min(0, "Charge can't be negative").max(100000, "Charge is too high").optional(),
}) satisfies z.ZodType<BounceChequeInput, z.ZodTypeDef, unknown>;

export const reflectChequeSchema = z.object({
  /** What the bounce charge should be from now on; left out = leave it as it is. */
  charge: bounceChequeSchema.shape.charge,
});

/** Record stock given to a field agent. Billing rate and stock are handled server-side. */
export const createAgentIssueSchema = z.object({
  agentId: id,
  note: z.string().trim().max(200, "Note is too long").optional(),
  items: z
    .array(z.object({ productId: id, quantity: z.coerce.number().int().positive("Quantity must be at least 1") }))
    .min(1, "Add at least one product")
    .max(100),
}) satisfies z.ZodType<CreateAgentIssueInput, z.ZodTypeDef, unknown>;

/** Clear units from an agent's holding: cash received, or an admin write-off (reason required). */
export const settleAgentSchema = z
  .object({
    productId: id,
    quantity: z.coerce.number().int().positive("Quantity must be at least 1"),
    method: z.enum(["PAID", "WRITE_OFF"]),
    reason: z.string().trim().max(200, "Reason is too long").optional(),
  })
  .refine((v) => v.method !== "WRITE_OFF" || (v.reason ?? "").length >= 3, {
    path: ["reason"],
    message: "A write-off needs a reason",
  }) satisfies z.ZodType<SettleAgentInput, z.ZodTypeDef, unknown>;

/** Any amount received from an agent. Not calculated against items. */
export const recordAgentPaymentSchema = z.object({
  amount: z.coerce.number({ invalid_type_error: "Enter an amount" }).positive("Amount must be more than 0").max(100_000_000, "Amount is too large"),
  note: z.string().trim().max(200, "Note is too long").optional(),
}) satisfies z.ZodType<RecordAgentPaymentInput, z.ZodTypeDef, unknown>;

// Query-string schemas: every value arrives as a string (or is absent).
export const paymentsQuerySchema = z.object({
  outletId: id.optional(),
  staffId: id.optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
});

export const reportsQuerySchema = z.object({
  from: dateStr.optional(),
  to: dateStr.optional(),
});

export const salesReportQuerySchema = z.object({
  from: dateStr.optional(),
  to: dateStr.optional(),
  outletId: id.optional(),
});

/** The MT DSR export needs a stated period, so both ends are required. */
export const mtDsrQuerySchema = z.object({
  from: dateStr,
  to: dateStr,
});

export const schemeSavingsQuerySchema = z.object({
  from: dateStr.optional(),
  to: dateStr.optional(),
  outletId: id.optional(),
  productId: id.optional(),
  staffId: id.optional(),
});

export const stockMovementsQuerySchema = z.object({
  productId: id.optional(),
  type: z.literal("RECEIVE").optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
});

const creditCommon = {
  reason: z.string().trim().min(1, "Choose a reason").max(200),
  restock: z.boolean(),
  /** Work it out and show it, without saving. */
  preview: z.boolean().optional(),
};
const creditQty = z.number().int().min(0).max(1_000_000);
/** Against one bill (its lines), or against an outlet (products, taken from its bills newest first). */
export const creditNoteSchema = z.union([
  z.object({ invoiceId: z.string().min(1), items: z.array(z.object({ invoiceItemId: z.string().min(1), quantity: creditQty })).min(1).max(300), ...creditCommon }),
  z.object({ outletId: z.string().min(1), items: z.array(z.object({ productId: z.string().min(1), quantity: creditQty })).min(1).max(300), ...creditCommon }),
]);
