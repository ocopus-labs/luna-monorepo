/**
 * HQ › Purchasing story data, shaped like `HqPurchasingDto`
 * (GET /franchise/:id/hq/purchasing): per outlet, open purchase orders,
 * goods received but not billed, and what it owes its suppliers with the
 * ageing. Money is decimal strings, as on the wire; totals are the server's
 * (`currencies[]`), never summed in the page.
 */

export interface PurchasingAgeing {
  not_due: string;
  d0_30: string;
  d31_60: string;
  d61_90: string;
  d90_plus: string;
}

export interface PurchasingOutlet {
  businessId: string;
  name: string;
  kind: 'store' | 'warehouse';
  currency: string;
  openPos: number;
  openPoValue: string | null;
  awaitingApproval: number;
  overduePos: number;
  draftPos: number;
  receiptsToBill: number;
  receiptsToBillValue: string | null;
  oldestReceiptToBill: string | null;
  balance: string | null;
  overdue: string | null;
  advances: string | null;
  suppliersOwed: number;
  suppliersOverdue: number;
  ageing: PurchasingAgeing | null;
}

export interface PurchasingCurrency {
  currency: string;
  outlets: number;
  balance: string;
  overdue: string;
  openPoValue: string;
  receiptsToBillValue: string;
  advances: string;
  ageing: PurchasingAgeing;
}

export interface CentralPo {
  purchaseOrderId: string;
  orderNumber: string;
  warehouseName: string;
  supplierName: string;
  orderDate: string;
  expectedDate: string | null;
  state: 'none' | 'allocated' | 'partly_sent' | 'sent';
  ordered: string;
  received: string;
  dispatched: string;
  branches: number;
}

/**
 * PROPOSED, not in `HqPurchasingDto` yet: the breakdowns the summary's
 * context bars need. Each is a sum the API already has the rows for
 * (receipts' dates, PO states, advance dates); UI-2 / the API PR adds them.
 */
export interface PurchasingBreakdown {
  receiptsByAge: Record<'thisWeek' | 'weeks1to4' | 'older', { value: string; count: number }>;
  posByState: Record<'sent' | 'partlyReceived' | 'late', { value: string; count: number }>;
  advancesOver30Days: string;
}

export interface Purchasing {
  asOf: string;
  breakdown: PurchasingBreakdown;
  money: boolean;
  outlets: PurchasingOutlet[];
  currencies: PurchasingCurrency[];
  centralPos: CentralPo[];
  notCovered: Array<{ businessId: string; name: string }>;
}

const ZERO_AGEING: PurchasingAgeing = {
  not_due: '0.00',
  d0_30: '0.00',
  d31_60: '0.00',
  d61_90: '0.00',
  d90_plus: '0.00',
};

function quiet(businessId: string, name: string): PurchasingOutlet {
  return {
    businessId,
    name,
    kind: 'store',
    currency: 'INR',
    openPos: 0,
    openPoValue: '0.00',
    awaitingApproval: 0,
    overduePos: 0,
    draftPos: 0,
    receiptsToBill: 0,
    receiptsToBillValue: '0.00',
    oldestReceiptToBill: null,
    balance: '0.00',
    overdue: '0.00',
    advances: '0.00',
    suppliersOwed: 0,
    suppliersOverdue: 0,
    ageing: ZERO_AGEING,
  };
}

export const PURCHASING: Purchasing = {
  asOf: '2026-10-28T10:42:00+05:30',
  breakdown: {
    receiptsByAge: {
      thisWeek: { value: '988356.00', count: 6 },
      weeks1to4: { value: '6130000.00', count: 6 },
      older: { value: '1272044.00', count: 2 },
    },
    posByState: {
      sent: { value: '128750.00', count: 2 },
      partlyReceived: { value: '161000.00', count: 1 },
      late: { value: '189198.10', count: 1 },
    },
    advancesOver30Days: '50000.00',
  },
  money: true,
  outlets: [
    {
      businessId: 'b-dc',
      name: 'Trendz DC Bhiwandi',
      kind: 'warehouse',
      currency: 'INR',
      openPos: 2,
      openPoValue: '350198.10',
      awaitingApproval: 1,
      overduePos: 1,
      draftPos: 0,
      receiptsToBill: 8,
      receiptsToBillValue: '7402044.00',
      oldestReceiptToBill: '2026-09-19',
      balance: '1841206.50',
      overdue: '412800.00',
      advances: '74000.00',
      suppliersOwed: 5,
      suppliersOverdue: 2,
      ageing: {
        not_due: '1124406.50',
        d0_30: '304000.00',
        d31_60: '245000.00',
        d61_90: '167800.00',
        d90_plus: '0.00',
      },
    },
    {
      businessId: 'b-ahd',
      name: 'Trendz Ahmedabad',
      kind: 'store',
      currency: 'INR',
      openPos: 1,
      openPoValue: '86450.00',
      awaitingApproval: 0,
      overduePos: 0,
      draftPos: 0,
      receiptsToBill: 6,
      receiptsToBillValue: '988356.00',
      oldestReceiptToBill: '2026-10-24',
      balance: '212400.00',
      overdue: '0.00',
      advances: '0.00',
      suppliersOwed: 2,
      suppliersOverdue: 0,
      ageing: { ...ZERO_AGEING, not_due: '212400.00' },
    },
    {
      businessId: 'b-pph',
      name: 'Trendz Pune Phoenix',
      kind: 'store',
      currency: 'INR',
      openPos: 1,
      openPoValue: '42300.00',
      awaitingApproval: 0,
      overduePos: 0,
      draftPos: 1,
      receiptsToBill: 0,
      receiptsToBillValue: '0.00',
      oldestReceiptToBill: null,
      balance: '58900.00',
      overdue: '18200.00',
      advances: '0.00',
      suppliersOwed: 1,
      suppliersOverdue: 1,
      ageing: { ...ZERO_AGEING, not_due: '40700.00', d0_30: '18200.00' },
    },
    quiet('b-and', 'Trendz Andheri'),
    quiet('b-ban', 'Trendz Bandra'),
    quiet('b-ngp', 'Trendz Nagpur'),
    quiet('b-nsk', 'Trendz Nashik'),
    quiet('b-pfc', 'Trendz Pune FC Road'),
    quiet('b-thn', 'Trendz Thane'),
  ],
  currencies: [
    {
      currency: 'INR',
      outlets: 9,
      balance: '2112506.50',
      overdue: '431000.00',
      openPoValue: '478948.10',
      receiptsToBillValue: '8390400.00',
      advances: '74000.00',
      ageing: {
        not_due: '1377506.50',
        d0_30: '322200.00',
        d31_60: '245000.00',
        d61_90: '167800.00',
        d90_plus: '0.00',
      },
    },
  ],
  centralPos: [
    {
      purchaseOrderId: 'po-114',
      orderNumber: 'PO-0114',
      warehouseName: 'Trendz DC Bhiwandi',
      supplierName: 'Tiruppur Knit Works',
      orderDate: '2026-10-19',
      expectedDate: '2026-10-30',
      state: 'partly_sent',
      ordered: '1240',
      received: '1240',
      dispatched: '760',
      branches: 6,
    },
    {
      purchaseOrderId: 'po-118',
      orderNumber: 'PO-0118',
      warehouseName: 'Trendz DC Bhiwandi',
      supplierName: 'Jaipur Block Prints',
      orderDate: '2026-10-25',
      expectedDate: '2026-11-04',
      state: 'allocated',
      ordered: '480',
      received: '0',
      dispatched: '0',
      branches: 4,
    },
  ],
  notCovered: [],
};

/** An area manager without a revenue role: counts only, `money: false`. */
export const PURCHASING_COUNTS: Purchasing = {
  ...PURCHASING,
  money: false,
  currencies: [],
  outlets: PURCHASING.outlets.map((o) => ({
    ...o,
    openPoValue: null,
    receiptsToBillValue: null,
    balance: null,
    overdue: null,
    advances: null,
    ageing: null,
  })),
};

/** A brand whose outlets have bought nothing through Luna yet. */
const ZERO_PART = { value: '0.00', count: 0 };

export const PURCHASING_FIRST_RUN: Purchasing = {
  ...PURCHASING,
  breakdown: {
    receiptsByAge: { thisWeek: ZERO_PART, weeks1to4: ZERO_PART, older: ZERO_PART },
    posByState: { sent: ZERO_PART, partlyReceived: ZERO_PART, late: ZERO_PART },
    advancesOver30Days: '0.00',
  },
  outlets: PURCHASING.outlets.map((o) => quiet(o.businessId, o.name)),
  currencies: [
    {
      currency: 'INR',
      outlets: 9,
      balance: '0.00',
      overdue: '0.00',
      openPoValue: '0.00',
      receiptsToBillValue: '0.00',
      advances: '0.00',
      ageing: ZERO_AGEING,
    },
  ],
  centralPos: [],
};

/** Two franchise outlets on a plan without HQ purchasing. */
export const PURCHASING_PARTLY_COVERED: Purchasing = {
  ...PURCHASING,
  outlets: PURCHASING.outlets.filter((o) => !['b-ngp', 'b-nsk'].includes(o.businessId)),
  notCovered: [
    { businessId: 'b-ngp', name: 'Trendz Nagpur' },
    { businessId: 'b-nsk', name: 'Trendz Nashik' },
  ],
};

/** Nothing late, past due or waiting: "Needs attention" filters every row out. */
export const PURCHASING_CALM: Purchasing = {
  ...PURCHASING,
  breakdown: {
    receiptsByAge: {
      thisWeek: { value: '988356.00', count: 6 },
      weeks1to4: { value: '7402044.00', count: 8 },
      older: ZERO_PART,
    },
    posByState: {
      sent: { value: '128750.00', count: 2 },
      partlyReceived: { value: '350198.10', count: 2 },
      late: ZERO_PART,
    },
    advancesOver30Days: '0.00',
  },
  outlets: PURCHASING.outlets.map((o) => ({
    ...o,
    awaitingApproval: 0,
    overduePos: 0,
    suppliersOverdue: 0,
    overdue: '0.00',
    ageing:
      o.ageing && o.balance
        ? { ...o.ageing, not_due: o.balance, d0_30: '0.00', d31_60: '0.00', d61_90: '0.00' }
        : o.ageing,
  })),
  currencies: PURCHASING.currencies.map((c) => ({
    ...c,
    overdue: '0.00',
    ageing: { not_due: c.balance, d0_30: '0.00', d31_60: '0.00', d61_90: '0.00', d90_plus: '0.00' },
  })),
};
