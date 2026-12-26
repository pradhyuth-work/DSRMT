// Shared request/response contracts used by both API routes and the dashboard UI.

export type InvoiceStatus = "PAID" | "PARTIAL" | "UNPAID";
/** UPI is read-only history — kept so old payments still display correctly, but never offered when recording a new one. */
/** ACTIVE counts as received; BOUNCED does not (the invoices it settled are open again). */
export type ChequeStatus = "ACTIVE" | "BOUNCED";

export type PaymentMethod = "CASH" | "CHEQUE" | "NET_BANKING" | "VOUCHER" | "SCHEME" | "UPI";
/** Selectable when recording a new payment. */
export const PAYMENT_METHODS = ["CASH", "CHEQUE", "NET_BANKING", "VOUCHER", "SCHEME"] as const satisfies readonly PaymentMethod[];
export type Role = "admin" | "stock" | "agent";
export type FulfilmentStatus = "PENDING" | "BILLED" | "DISPATCHED" | "CANCELLED";
export type StockMovementType = "RECEIVE" | "ADJUST" | "DISPATCH" | "BILL" | "AGENT_ISSUE" | "CANCEL_RETURN";

export interface AuthUser {
  id: string;
  name: string;
  username: string;
  role: Role;
}

export interface LoginInput {
  username: string;
  pin: string;
}

export interface LoginResponse {
  token: string;
  user: AuthUser;
}

export interface ProductDTO {
  id: string;
  /** Admin and stock only. */
  sticksPerPack?: number | null;
  /** Human-facing sequential number shown and sorted on in the UI. */
  productCode: number;
  name: string;
  unitPrice: number;
  /** Promotional per-unit price for "with scheme" orders — null if never set, or if scheme
   * pricing is currently switched off for this product (see schemeActive). */
  schemePrice: number | null;
  /** Whether schemePrice is currently active. Admin-only (schemePrice already reflects it
   * for every other purpose — pricing, availability checks — so other roles don't need it). */
  schemeActive?: boolean;
  /** The scheme price kept in storage even while schemeActive is false, so the Stock UI can
   * reactivate it without asking for the number again. Admin-only. */
  schemeStoredPrice?: number | null;
  /** Omitted for field agents, who only see whether an item is in stock. */
  stockQty?: number;
  inStock: boolean;
  /** Admin and stock: e-invoice details used for the draft invoice. */
  mrp?: number | null;
  gstRate?: number;
  hsnCode?: string | null;
  taxMode?: "MRP" | "INCLUSIVE" | "EXCLUSIVE";
  /** Admin and stock: e-invoice unit code (NOS, PAC, ...). */
  uqc?: string;
  /** All roles: the GST % added on top of the price, set only for tax-exclusive products. */
  taxOnTop?: number;
  createdAt: string;
}

export interface OutletDTO {
  id: string;
  name: string;
  phone: string;
  address: string;
  gstNumber: string | null;
  pincode: string | null;
  city?: string | null;
  billingAddress?: string | null;
  billingCity?: string | null;
  billingPincode?: string | null;
  /** Made at the POS and not yet approved by an admin. */
  pendingReview?: boolean;
  routeId: string | null;
  routeName: string | null;
  /** Derived from the outlet's route, if any. */
  agentId: string | null;
  agentName: string | null;
  /** Soft-hidden from order-taking pickers; still visible (and editable) in outlet management and every report. */
  hidden: boolean;
}

export interface HideOutletInput {
  hidden: boolean;
}

export type BalanceAdjustmentMode = "set" | "adjust";

export interface CorrectBalanceInput {
  mode: BalanceAdjustmentMode;
  /** The target balance for "set"; the signed amount to apply for "adjust". */
  value: number;
  reason: string;
}

export interface BalanceAdjustmentDTO {
  id: string;
  outletId: string;
  outletName: string;
  oldBalance: number;
  newBalance: number;
  delta: number;
  mode: BalanceAdjustmentMode;
  reason: string;
  createdByName: string;
  createdAt: string;
}

export interface UpdateOutletInput {
  name?: string;
  phone?: string;
  address?: string;
  gstNumber?: string | null;
  /** 6 digits, or null/blank to clear. */
  pincode?: string | null;
  city?: string | null;
  /** Billing (GST registered) address, set when goods ship elsewhere; blank to clear. */
  billingAddress?: string | null;
  billingCity?: string | null;
  billingPincode?: string | null;
  routeId?: string | null;
}

export interface BulkOutletRow {
  name: string;
  phone?: string;
  address?: string;
  gstNumber?: string;
  /** 6 digits; optional here, but needed before an e-invoice can be made. */
  pincode?: string;
  /** Matched by exact (case-insensitive) name against an existing route. Blank = no route. */
  routeName?: string;
}

export interface BulkOutletInput {
  rows: BulkOutletRow[];
}

export interface BulkOutletResultRow {
  row: number;
  outletId: string;
  outletName: string;
  routeName: string | null;
}

export interface BulkOutletResponse {
  results: BulkOutletResultRow[];
}

export interface RouteDTO {
  id: string;
  name: string;
  agentId: string | null;
  agentName: string | null;
  outletCount: number;
}

export interface CreateRouteInput {
  name: string;
  agentId: string | null;
}

export interface UpdateRouteInput {
  name?: string;
  agentId?: string | null;
}

/** Just enough of an outlet's ledger to collect a payment against it sensibly. */
export interface OutletBalanceDTO {
  outletId: string;
  outletName: string;
  balance: number;
  /** Sum of manual balance adjustments on the outlet (e.g. cheque bounce charges). Not included in
   * `balance`; only the ledger route fills it, for screens that show the full amount owed. */
  adjustmentTotal?: number;
  /** Age of the single oldest open invoice, in days — null when there's nothing outstanding. */
  oldestInvoiceDays: number | null;
  openInvoices: { id: string; invoiceNumber: string | null; balanceDue: number; createdAt: string; daysOutstanding: number; /** Full invoice amount; only the credit list fills it. */ totalAmount?: number }[];
}

/** One row of the admin+stock "who owes money" list — OutletBalanceDTO plus just enough to
 * display and find the outlet, without the full reports view's company-wide and
 * staff-performance figures (admin only). */
export interface OutletCreditDTO extends OutletBalanceDTO {
  phone: string;
  routeName: string | null;
  /** Derived from the outlet's route, if any — lets stock filter this list by field agent. */
  agentId: string | null;
  agentName: string | null;
  totalBilled: number;
  totalPaid: number;
  /** Invoices, payments, credit notes, bounce charges and corrections; `balance` is its closing figure. */
  entries: LedgerEntry[];
}

export interface StaffDTO {
  id: string;
  name: string;
  phone: string;
  username: string | null;
  role: Role;
  active: boolean;
  /** True when the person has both a username and a PIN set. */
  canLogin: boolean;
  /** Usual delivery vehicle; pre-fills the vehicle number when their orders are billed. */
  vehicleNo: string | null;
}

export interface CreateStaffInput {
  name: string;
  phone: string;
  username: string;
  pin: string;
  role: Role;
  vehicleNo?: string;
}

export interface UpdateStaffInput {
  name?: string;
  phone?: string;
  username?: string;
  role?: Role;
  active?: boolean;
  /** "" clears it. */
  vehicleNo?: string;
}

export interface ResetPinInput {
  pin: string;
}

export interface ResetPinResponse {
  /** Returned when admins reset their own PIN, since their old token stops working. */
  token?: string;
}

export interface SaleItemInput {
  productId: string;
  quantity: number;
  /** Prices this line off Product.schemePrice instead of unitPrice. The product must have one set. */
  hasScheme?: boolean;
}

export interface CreateSaleInput {
  outletId: string;
  /** Order owner. Required for admins; ignored for agents (always themselves). */
  staffId?: string;
  items: SaleItemInput[];
  paidAmount: number;
  paymentMethod: PaymentMethod;
  notes?: string;
}

export interface CreateSaleResponse {
  invoice: {
    id: string;
    totalAmount: number;
    paidAmount: number;
    balanceDue: number;
    status: InvoiceStatus;
    fulfilmentStatus: FulfilmentStatus;
    createdAt: string;
    items: { productId: string; productName: string; quantity: number; unitPrice: number; subtotal: number; hasScheme: boolean }[];
  };
}

export interface OrderItemDTO {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  /** Whether this line is priced with scheme rates. Toggleable while PENDING; locked once billed. */
  hasScheme: boolean;
  /** GST inside this line's amount, worked on MRP. Null when the product has no MRP. */
  gstAmount: number | null;
}

export interface OrderDTO {
  id: string;
  /** The manually-entered bill-book number. Null until the order is billed. */
  invoiceNumber: string | null;
  outletId: string;
  outletName: string;
  staffId: string;
  staffName: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  status: InvoiceStatus;
  fulfilmentStatus: FulfilmentStatus;
  createdAt: string;
  billedAt: string | null;
  billedByName: string | null;
  dispatchedAt: string | null;
  dispatchedByName: string | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
  /** Written in the bill book / Target and only copied in — no GST invoice made here. */
  billedOutside: boolean;
  /** Made at the admin-only POS. */
  posBill: boolean;
  taxMode: "MRP" | "INCLUSIVE" | "EXCLUSIVE";
  vehicleNo: string | null;
  /** The order owner's usual vehicle — pre-fills the vehicle number at billing. */
  agentVehicleNo: string | null;
  einvExportedAt: string | null;
  items: OrderItemDTO[];
}

/** Delivery address when it differs from the buyer's registered one. */
export interface ShipToInput {
  name?: string;
  address: string;
  city: string;
  pincode: string;
  /** GST state code of the delivery place; it becomes the place of supply. */
  state: string;
}

export interface BillOrderInput {
  /** Hand-entered bill-book number = "billed outside the app" (flagged, no e-invoice).
   * Leave out to bill in the app: the next number in the MTR series is used. */
  invoiceNumber?: string;
  /** The bill-book amount, copied in by hand alongside the number — becomes the order's
   * totalAmount/balanceDue from here on, the figure payments are collected against.
   * Required with invoiceNumber; ignored when billing in the app (the item total is used). */
  amount?: number;
  /** Vehicle for the e-way bill part of the e-invoice (in-app billing only). */
  vehicleNo?: string;
  shipTo?: ShipToInput;
}

export interface InvoiceSeriesDTO {
  prefix: string;
  next: number | null;
  /** Freed numbers waiting to be handed out again. */
  reusable: number[];
  /** Highest number already used under the prefix. */
  highestUsed: number;
}
export interface TaxReportTable {
  name: string;
  header: string[];
  rows: (string | number | null)[][];
}
export interface PosBillInput {
  /** An existing outlet, or a new one made on the spot (it stays "pending review"). Exactly one. */
  outletId?: string;
  newOutlet?: { name: string; gstNumber?: string | null; address?: string; city?: string; pincode?: string; phone?: string };
  /** State code for a B2C bill / new outlet without a GSTIN; a GSTIN's own state wins. Default 29. */
  placeOfSupply?: string;
  taxMode: "MRP" | "INCLUSIVE" | "EXCLUSIVE";
  /** Each line may carry its own tax option; `taxMode` above is the default for lines without one. */
  shipTo?: ShipToInput;
  items: { productId: string; quantity: number; price: number; mrp?: number | null; taxMode?: "MRP" | "INCLUSIVE" | "EXCLUSIVE" }[];
}

export interface ReverseBillInput {
  reason: string;
  /** true: back to Pending so it can be billed again; false: cancelled. */
  returnToPending: boolean;
  /** Hand the invoice number back to the series (never for an exported or outside-series number). */
  reuseNumber: boolean;
  /** The invoice number typed again to confirm. */
  confirm: string;
  /** Cancel in the app although a live IRN is still active (too late to cancel on the portal). */
  force?: boolean;
}
export interface SetInvoiceSeriesInput {
  next: number;
}

export interface EinvoiceSetupProduct {
  id: string;
  name: string;
  unitPrice: number;
  hsnCode: string | null;
  gstRate: number;
  mrp: number | null;
  uqc: string;
  taxMode: "MRP" | "INCLUSIVE" | "EXCLUSIVE";
}
export interface EinvoiceSetupOutlet {
  id: string;
  name: string;
  gstNumber: string;
  address: string;
  pincode: string | null;
  city: string | null;
}
export interface EinvoiceSetupDTO {
  products: EinvoiceSetupProduct[];
  /** Only outlets that have a GSTIN — the rest are B2C and need no e-invoice. */
  outlets: EinvoiceSetupOutlet[];
}
export interface EinvoiceSetupInput {
  products?: { id: string; hsnCode: string | null; gstRate: number; mrp: number | null; uqc: string; taxMode?: "MRP" | "INCLUSIVE" | "EXCLUSIVE" }[];
  outlets?: { id: string; pincode: string | null; city: string | null }[];
}

export interface EinvoiceReportRow {
  invoiceNumber: string;
  ready: boolean;
  errors: string[];
  warnings: string[];
}
export interface EinvoiceReportDTO {
  ready: number;
  blocked: number;
  /** Bills to outlets without a GSTIN (B2C): no e-invoice is needed, so they are not "blocked". */
  notApplicable: number;
  rows: EinvoiceReportRow[];
}

export interface EInvoiceDTO {
  invoiceId: string;
  /** The number as filed, e.g. MTR-312. */
  docNo: string;
  testMode: boolean;
  status: "SENDING" | "GENERATED" | "FAILED" | "UNKNOWN" | "CANCELLING" | "CANCELLED";
  irn: string | null;
  ackNo: string | null;
  ackDate: string | null;
  ewbStatus: "NOT_REQUESTED" | "SENDING" | "GENERATED" | "FAILED" | "UNKNOWN" | "CANCELLED";
  ewbNo: string | null;
  ewbDate: string | null;
  ewbValidUpto: string | null;
  ewbError: string | null;
  vehicleNo: string | null;
  error: string | null;
  cancelledAt: string | null;
}
export interface EInvoiceListDTO {
  testMode: boolean;
  ready: boolean;
  /** Why the GSP can't be used yet (null when ready). */
  problem: string | null;
  records: EInvoiceDTO[];
}

export interface UpdateOrderInput {
  outletId?: string;
  items?: SaleItemInput[];
}

export interface ToggleSchemeInput {
  productId: string;
  hasScheme: boolean;
}

export interface DispatchBulkInput {
  orderIds: string[];
}

export interface DispatchBulkResponse {
  orders: OrderDTO[];
}

export interface UpdateProductInput {
  name?: string;
  unitPrice?: number;
  /** Pass null to clear it — also switches schemeActive off. Setting a value switches it
   * back on, unless schemeActive is passed explicitly alongside it. */
  schemePrice?: number | null;
  /** Flips scheme pricing on/off without touching the stored price. */
  schemeActive?: boolean;
  /** E-invoice / GST details. */
  hsnCode?: string | null;
  mrp?: number | null;
  gstRate?: number;
  uqc?: string;
  taxMode?: "MRP" | "INCLUSIVE" | "EXCLUSIVE";
}

export interface ToggleAllSchemesInput {
  active: boolean;
}

export interface ToggleAllSchemesResponse {
  count: number;
  active: boolean;
}

export interface ChangeProductCodeInput {
  newCode: number;
}

export interface AdjustStockInput {
  /** Signed change: positive adds stock, negative removes it. */
  change: number;
  reason: string;
}

export type StockMovementDirection = "IN" | "OUT";

export interface StockMovementDTO {
  id: string;
  productId: string;
  productName: string;
  change: number;
  type: StockMovementType;
  /** Derived from type (and, for ADJUST, the sign of change) — RECEIVE/CANCEL_RETURN and a
   * positive ADJUST are "IN"; DISPATCH and a negative ADJUST are "OUT". */
  direction: StockMovementDirection;
  reason: string | null;
  supplierRef: string | null;
  invoiceId: string | null;
  staffName: string;
  createdAt: string;
}

export interface StockMovementsQuery {
  productId?: string;
  type?: "RECEIVE";
  from?: string;
  to?: string;
}

export interface CreatePaymentInput {
  outletId: string;
  /** Who received it — an admin or stock incharge. Defaults to the signed-in user; ignored
   * for the stock role (always attributed to itself). */
  staffId?: string;
  /** Ignored for CHEQUE, NET_BANKING and VOUCHER payments, where the total is the sum of `entries`. */
  amount?: number;
  paymentMethod: PaymentMethod;
  /** Required (at least one) for CHEQUE, NET_BANKING and VOUCHER payments — one per cheque,
   * bank transfer or voucher, each settling invoices in turn (FIFO). */
  entries?: PaymentEntryInput[];
  notes?: string;
}

export interface PaymentEntryInput {
  /** Cheque serial number, bank transfer reference/UTR, or voucher number. */
  reference: string;
  /** YYYY-MM-DD — the date on the cheque, or the date the transfer/voucher was made. */
  date: string;
  amount: number;
}

export interface PaymentAllocation {
  invoiceId: string;
  invoiceNumber: string | null;
  applied: number;
  balanceDue: number;
  status: InvoiceStatus;
}

export interface CreatePaymentResponse {
  amount: number;
  allocations: PaymentAllocation[];
}

export interface PaymentDTO {
  id: string;
  outletId: string;
  outletName: string;
  staffId: string;
  staffName: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  amount: number;
  paymentMethod: PaymentMethod;
  chequeNumber: string | null;
  chequeDate: string | null;
  /** Ties the rows of one physical cheque together; null for non-cheque payments. */
  chequeGroupId: string | null;
  chequeStatus: ChequeStatus;
  /** Latest bounce / reflect-again of this cheque, if it has ever bounced. */
  chequeBouncedAt: string | null;
  chequeBounceReason: string | null;
  chequeReflectedAt: string | null;
  notes: string | null;
  createdAt: string;
}

export interface BounceChequeInput {
  reason?: string;
  charge?: number;
}

export interface BounceChequeResponse {
  amount: number;
  /** The bounce charge added to the outlet's balance. */
  fee: number;
  /** Each invoice the cheque had settled, and what was added back to it. */
  restored: { invoiceId: string; invoiceNumber: string | null; amount: number; balanceDue: number }[];
}

export interface ReflectChequeResponse {
  amount: number;
  allocations: PaymentAllocation[];
  /** How much the bounce charge moved by (negative = removed). */
  chargeChange: number;
}

export interface ChequeEventDTO {
  id: string;
  action: "BOUNCED" | "REFLECTED";
  reason: string | null;
  amount: number;
  fee: number;
  staffName: string;
  createdAt: string;
}

export interface PaymentsQuery {
  outletId?: string;
  /** Ignored server-side for the stock role, which always sees only its own collections (plus every cheque). */
  staffId?: string;
  from?: string;
  to?: string;
}

export interface CreateProductInput {
  name: string;
  unitPrice: number;
  stockQty: number;
  /** Optional: if it collides with an existing product's code, that product (and every later one) shifts up by 1. */
  productCode?: number;
}

/** A product that isn't in the list yet, described on a purchase line. GST % and pack size come from the line. */
export interface NewPurchaseProduct {
  name: string;
  /** Selling price. */
  unitPrice: number;
  mrp: number;
  hsnCode: string;
  /** GPI brand code (CIG + 7 digits), so the next uploaded bill finds the product. */
  gpiCode?: string;
}

/** A GPI code saved with a product. */
export interface GpiCodeDTO {
  code: string;
  product: string;
  sticksPerPack: number | null;
}

export interface BulkReceiveRow {
  /** Matched case-insensitively against existing product names, unless newProduct is given. */
  name: string;
  /** Adds this product with the bill. */
  newProduct?: NewPurchaseProduct;
  quantity: number;
  /** "M" = thousands of sticks; "PCS" for items bought by the piece. */
  unit: "M" | "PACK" | "PCS";
  /** Purchase price for the whole quantity. */
  total: number;
  /** 1 for piece items. */
  sticksPerPack: number;
  hsnCode: string;
  gstRate: number;
  /** MRP per pack; set when tax is worked on MRP (priceMode MRP, or EXCLUSIVE with tax on MRP). */
  mrp?: number;
}

/** One supplier bill. */
export interface BulkReceiveInput {
  supplierName: string;
  supplierGstin: string;
  invoiceNo: string;
  /** YYYY-MM-DD */
  invoiceDate: string;
  priceMode: "MRP" | "INCLUSIVE" | "EXCLUSIVE";
  rows: BulkReceiveRow[];
}

/** The supplier master (see Prisma Supplier model) — built up automatically from inwarded bills. */
export interface SupplierDTO {
  id: string;
  name: string;
  gstin: string;
}

export interface PurchaseDTO {
  id: string;
  /** Entry number given when the bill was recorded, e.g. "MTP-0007". */
  entryNo: string;
  supplierName: string;
  supplierGstin: string;
  invoiceNo: string;
  invoiceDate: string;
  priceMode: "MRP" | "INCLUSIVE" | "EXCLUSIVE";
  taxable: number;
  tax: number;
  amount: number;
  lines: { id: string; productId: string; productName: string; hsnCode: string; gstRate: number; packs: number; quantity: number; quantityUnit: "M" | "PACK" | "PCS"; price: number; priceUnit: "M" | "PACK" | "PCS"; sticksPerPack: number; amount: number; mrp: number | null; taxable: number; tax: number }[];
}

/**
 * Edit of a saved supplier bill: header fields plus the lines as they should now be. A line without an id is new;
 * a line left out is removed. knownLineIds are the lines the bill had when the edit was opened.
 */
export interface PurchaseUpdateInput {
  supplierName: string;
  supplierGstin: string;
  invoiceNo: string;
  invoiceDate: string;
  priceMode: "MRP" | "INCLUSIVE" | "EXCLUSIVE";
  knownLineIds: string[];
  /** newProduct stands in for productId when the product is not in the list yet. */
  lines: { id?: string; productId?: string; newProduct?: NewPurchaseProduct; sticksPerPack?: number; quantity: number; unit: "M" | "PACK" | "PCS"; total: number; gstRate: number; mrp?: number }[];
}

export interface BulkReceiveResultRow {
  row: number;
  action: "RESTOCK" | "CREATE";
  productId: string;
  productCode: number;
  productName: string;
  newStockQty: number;
}

export interface BulkReceiveResponse {
  entryNo: string;
  results: BulkReceiveResultRow[];
}

export interface BulkRateRow {
  /** Existing product name (matched case-insensitively). */
  name: string;
  unitPrice: number;
}

export interface BulkRateInput {
  rows: BulkRateRow[];
}

export interface BulkRateResultRow {
  row: number;
  productId: string;
  productCode: number;
  productName: string;
  unitPrice: number;
}

export interface BulkRateResponse {
  results: BulkRateResultRow[];
}

export interface BulkAdjustRow {
  /** Existing product name (matched case-insensitively). */
  name: string;
  /** Signed change: positive adds stock, negative removes it. */
  change: number;
  reason: string;
}

export interface BulkAdjustInput {
  rows: BulkAdjustRow[];
}

export interface BulkAdjustResultRow {
  row: number;
  productId: string;
  productCode: number;
  productName: string;
  change: number;
  newStockQty: number;
}

export interface BulkAdjustResponse {
  results: BulkAdjustResultRow[];
}

export interface RestockInput {
  quantity: number;
  reason?: string;
  /** The supplier's bill/reference for this receipt — free text, optional. */
  supplierRef?: string;
}

export interface DashboardMetrics {
  totalBilled: number;
  totalCollected: number;
  totalOutstanding: number;
  /** Current calendar month (India time): label like "Oct 2026", billed and collected within it. */
  monthLabel: string;
  monthBilled: number;
  monthCollected: number;
  totalStockValue: number;
  invoiceCount: number;
  /** Outlets whose single oldest unpaid invoice is past DAYS_CRITICAL_THRESHOLD (lib/money.ts). */
  outletsOver30Days: number;
  /** Running month-to-date totals, one value per day from the 1st (India time) to today; the last value equals monthBilled / monthCollected. Drives the stat-card trend lines. */
  trends: { billed: number[]; collected: number[] };
}

export interface LedgerEntry {
  date: string;
  type: "INVOICE" | "PAYMENT" | "ADJUSTMENT" | "CREDIT_NOTE";
  reference: string;
  description: string;
  debit: number;
  credit: number;
  runningBalance: number;
}

export interface OutletLedger {
  outletId: string;
  outletName: string;
  phone: string;
  routeId: string | null;
  routeName: string | null;
  agentId: string | null;
  agentName: string | null;
  hidden: boolean;
  totalBilled: number;
  totalPaid: number;
  /** Sum of every open invoice's balance plus every manual correction's net effect — the true all-time ledger total. */
  balance: number;
  /** Age of the single oldest open invoice, in days — null when there's nothing outstanding. */
  oldestInvoiceDays: number | null;
  /** Unsettled invoices, oldest first — the order payments are applied in. */
  openInvoices: { id: string; invoiceNumber: string | null; balanceDue: number; createdAt: string; daysOutstanding: number }[];
  entries: LedgerEntry[];
}

export interface StaffPerformance {
  staffId: string;
  staffName: string;
  phone: string;
  totalOrders: number;
  totalSales: number;
  totalCollected: number;
  cashCollected: number;
  chequeCollected: number;
  netBankingCollected: number;
  voucherCollected: number;
  schemeCollected: number;
  uncollectedBalance: number;
}

export interface ReportsQuery {
  /** Date-filters staffPerformance only; dashboard totals and outlet ledgers stay all-time. */
  from?: string;
  to?: string;
}

export interface ReportsResponse {
  dashboard: DashboardMetrics;
  outletLedgers: OutletLedger[];
  staffPerformance: StaffPerformance[];
}

export interface SalesReportQuery {
  from?: string;
  to?: string;
  outletId?: string;
}

export interface MtDsrQuery {
  from: string;
  to: string;
}

export interface ProductSalesRow {
  productId: string;
  productName: string;
  unitPrice: number;
  orders: number;
  qtySold: number;
  revenue: number;
  pctOfTotal: number;
}

export interface OutletSalesRow {
  outletId: string;
  outletName: string;
  orders: number;
  grossSales: number;
  paymentsReceived: number;
  balance: number;
  /** Age, in days, of the oldest invoice in this range that still has a balance due — null if none. */
  oldestInvoiceDays: number | null;
}

export interface SkuMatrixResponse {
  outlets: { id: string; name: string; total: number }[];
  products: { id: string; name: string; total: number }[];
  /** cells[outletIndex][productIndex] = quantity sold, aligned to the outlets/products arrays above. */
  cells: number[][];
}

export interface SalesReportResponse {
  ordersCount: number;
  totalSales: number;
  totalPayments: number;
  byProduct: ProductSalesRow[];
  byOutlet: OutletSalesRow[];
  skuMatrix: SkuMatrixResponse;
}

export interface SchemeSavingsQuery {
  from?: string;
  to?: string;
  outletId?: string;
  productId?: string;
  staffId?: string;
}

/** One row of a Scheme Savings breakdown table — by outlet, product, agent or month.
 * `id`/`name` are the group's key and label (for byMonth: "2026-01" and "Jan 2026"). */
export interface SchemeSavingsBreakdownRow {
  id: string;
  name: string;
  billed: number;
  atScheme: number;
  saved: number;
  pctSaved: number;
}

/** One line of a bill, for the Bills-tab drill-down modal. `saved` is this line's share of
 * the bill's overall saving (see SchemeSavingsResponse), prorated by its share of the bill's
 * scheme total — not simply `(schemeUnitPrice - unitPrice) * quantity` on its own. */
export interface SchemeSavingsBillLine {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  listUnitPrice: number;
  listPriceEstimated: boolean;
  /** Null when the product had no active scheme price at billing time. */
  schemeUnitPrice: number | null;
  schemePriceEstimated: boolean;
  saved: number;
}

export interface SchemeSavingsBillRow {
  invoiceId: string;
  invoiceNumber: string | null;
  outletName: string;
  agentName: string;
  billedAt: string;
  billedAmount: number;
  atScheme: number;
  saved: number;
  items: SchemeSavingsBillLine[];
}

/**
 * Scheme Savings: per bill, what was actually entered (Invoice.totalAmount) vs. what it would
 * total if given at scheme ("what it would be if given at scheme" — each line's scheme price,
 * falling back to its full/list price where no scheme was available). `billed` is the
 * full-price sum (informational context), `atScheme` is the scheme-total sum, and `saved` is
 * entered-minus-scheme — a bill that matches its scheme total exactly contributes nothing and
 * doesn't appear in `bills` or the breakdowns.
 */
export interface SchemeSavingsResponse {
  billed: number;
  atScheme: number;
  saved: number;
  /** `saved` as a percentage of `atScheme` — 0 when `atScheme` is 0. */
  pctSaved: number;
  /** Number of bills counted (i.e. `bills.length`). */
  billCount: number;
  /** Lines whose full or scheme price was back-filled (migrations 0018/0019) rather than
   * captured live at billing. */
  estimatedLines: number;
  byOutlet: SchemeSavingsBreakdownRow[];
  byProduct: SchemeSavingsBreakdownRow[];
  byAgent: SchemeSavingsBreakdownRow[];
  byMonth: SchemeSavingsBreakdownRow[];
  bills: SchemeSavingsBillRow[];
}

export interface ApiError {
  error: string;
  details?: unknown;
}


// ---- Agent Issue: stock given to a field agent without billing an outlet ----

export type AgentSettlementType = "PAID" | "WRITE_OFF";

export interface CreateAgentIssueInput {
  agentId: string;
  note?: string;
  items: { productId: string; quantity: number }[];
}

export interface AgentIssueItemDTO {
  productId: string;
  productName: string;
  quantity: number;
  /** The billing rate frozen at the moment of issue (tax already inside). */
  unitPrice: number;
  subtotal: number;
}

export interface AgentIssueDTO {
  id: string;
  number: string;
  agentId: string;
  agentName: string;
  note: string | null;
  totalAmount: number;
  createdByName: string;
  createdAt: string;
  items: AgentIssueItemDTO[];
}

export interface AgentHoldingDTO {
  productId: string;
  productName: string;
  quantity: number;
  /** Units in hand times the rate they were issued at. */
  value: number;
  /** Whole days since the oldest unsettled issue of this product. */
  oldestDays: number;
  /** The same units split by the issue they came from, oldest first. */
  lots: { issueId: string; issuedAt: string; quantity: number; value: number; days: number }[];
}

export interface AgentBalanceDTO {
  agentId: string;
  agentName: string;
  active: boolean;
  /** What the agent still owes. */
  balance: number;
  unitsInHand: number;
  /** Whole days since the oldest unsettled issue, or null when nothing is open. */
  oldestDays: number | null;
  holdings: AgentHoldingDTO[];
}

export interface AgentLedgerEntryDTO {
  id: string;
  date: string;
  type: "ISSUE" | AgentSettlementType | "PAYMENT";
  /** The issue number for an ISSUE row, otherwise null. */
  ref: string | null;
  productName: string;
  quantity: number;
  /** Added to the balance (an issue). */
  debit: number;
  /** Taken off the balance (cash received or a write-off). */
  credit: number;
  /** Running balance after this entry. */
  balance: number;
  note: string | null;
}

export interface SettleAgentInput {
  productId: string;
  quantity: number;
  method: AgentSettlementType;
  /** Required for WRITE_OFF. */
  reason?: string;
}

/** Money received from an agent, any amount, not tied to products or units. */
export interface RecordAgentPaymentInput {
  amount: number;
  note?: string;
}

export interface RecordAgentPaymentResponse {
  amount: number;
  balance: number;
}

export interface SettleAgentResponse {
  amount: number;
  balance: number;
}

/** One row of an uploaded bills CSV (BillDate, Series, NUMBER, Buyer, Product, Rate, Qty). */
export interface ExternalBillCsvRow {
  date: string;
  series: string;
  number: string;
  buyer: string;
  product: string;
  rate: number;
  qty: number;
}

export interface ExternalBillUploadInput {
  rows: ExternalBillCsvRow[];
  /** Used for rows whose date is blank and that have no dated row above them. */
  defaultDate?: string;
  /** CSV product name (any case) -> product id, picked by hand for names that do not match. */
  aliases?: Record<string, string>;
  /** true = check only, save nothing. */
  dryRun: boolean;
}

export interface ExternalBillPreviewBill {
  invoiceNumber: string;
  date: string;
  buyer: string;
  lines: number;
  /** Rate x Qty, before GST (Target's "Gross"). */
  gross: number;
  /** Bill total = gross + GST. */
  total: number;
  taxable: number;
  tax: number;
  /** "new" is saved; "exists" was uploaded before and is skipped. */
  status: "new" | "exists";
}

export interface ExternalBillUploadResult {
  dryRun: boolean;
  bills: ExternalBillPreviewBill[];
  /** CSV product names with no matching product: pick one for each before saving. */
  unmatchedProducts: string[];
  errors: { row: number; error: string }[];
  /** Worth a look but not blocking, e.g. a Rate above the MRP. */
  warnings: string[];
  imported: number;
  skipped: number;
}

export interface ExternalBillDTO {
  id: string;
  invoiceNumber: string;
  date: string;
  buyer: string;
  lines: number;
  gross: number;
  taxable: number;
  tax: number;
  total: number;
  /** Day it was uploaded (yyyy-mm-dd, India time) and the upload it came with. */
  uploadedOn: string;
  batchId: string;
  items: { product: string; hsn: string; qty: number; rate: number; mrp: number | null; gstRate: number; taxable: number; tax: number; gross: number }[];
}

interface CreditNoteCommon {
  reason: string;
  /** Put the returned units back into stock. */
  restock: boolean;
}
/** Goods returned against one bill. */
export interface BillCreditInput extends CreditNoteCommon {
  invoiceId: string;
  items: { invoiceItemId: string; quantity: number }[];
}
/** Goods returned by an outlet from any of its bills; the app picks the bills, newest first. */
export interface OutletCreditInput extends CreditNoteCommon {
  outletId: string;
  items: { productId: string; quantity: number }[];
}
export type CreditNoteInput = BillCreditInput | OutletCreditInput;

export interface ReturnableDTO {
  invoiceId: string;
  invoiceNumber: string;
  outletName: string;
  totalAmount: number;
  balanceDue: number;
  /** Credit notes already made against this bill. */
  existing: string[];
  items: { invoiceItemId: string; name: string; quantity: number; returned: number; unitPrice: number; gstRate: number }[];
}

/** Everything an outlet can still return, added up over its bills. */
export interface OutletReturnableDTO {
  outletId: string;
  outletName: string;
  /** Owed on the outlet's open bills. */
  balanceDue: number;
  bills: number;
  /** How many of those bills were made outside the app. */
  outside: number;
  /** Bills that can't be returned against here: no bill number, or for another state. */
  skipped: number;
  products: { productId: string; name: string; quantity: number; returned: number; bills: number; minPrice: number; maxPrice: number }[];
}

export interface CreditPreviewDTO {
  number: string;
  /** What is taken from which bill. */
  lines: { invoiceNumber: string; name: string; quantity: number; unitPrice: number; amount: number; outside: boolean }[];
  total: number;
  taxable: number;
  tax: number;
  roundOff: number;
  balanceBefore: number;
  balanceAfter: number;
  others: { invoiceNumber: string; applied: number }[];
  creditBalance: number;
}

export interface CreditNoteDTO {
  id: string;
  number: string;
  noteDate: string;
  invoiceId: string;
  invoiceNumber: string;
  outletName: string;
  gstin: string | null;
  reason: string;
  restocked: boolean;
  totalAmount: number;
  creditBalance: number;
  summary: string;
  irnStatus: string;
  irn: string | null;
  irnError: string | null;
  irnTest: boolean;
}
