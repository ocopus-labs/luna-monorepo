/**
 * Store dashboard story data, shaped like `HomeResponseDto`
 * (GET /business/:id/home) plus the net-sales figures the page reads from
 * the analytics summary, and `OutletsTodayResponseDto` for the other
 * outlets. Money is in rupees as numbers here (the home DTO's shape).
 */

export interface HomeHour {
  hour: number;
  orders: number;
  previousOrders: number;
}

export interface Home {
  asOf: string;
  isToday: boolean;
  firstOrderAt: string | null;
  sales: {
    netSales: number;
    previousNetSales: number | null;
    bills: number;
    previousBills: number | null;
    averageBill: number;
    previousAverageBill: number | null;
    itemsSold: number;
    /** PROPOSED (not in the home DTO yet): bills by size, and pieces returned today. */
    billSizes: { under1k: number; to3k: number; over3k: number };
    piecesReturned: number;
    /** Net sales by tender (the payments summary's split). */
    paidBy: { upi: number; card: number; cash: number };
  } | null;
  hours: {
    buckets: HomeHour[];
    currentHour: number | null;
    tradingHours: { first: number; last: number };
  };
  live: {
    openOrders: number;
    drawer: {
      status: 'open' | 'closed';
      openedAt: string;
      openedBy: string;
      expected: number;
    } | null;
    approvals: { expenses: number };
    lowStock: { count: number; low: number; out: number; withoutLevels: number; items: string[] };
    transfers: { incoming: number; from: string | null };
    onDuty: { count: number; names: string[] };
    alterations: { dueToday: number };
  };
  topItems: Array<{ key: string; name: string; quantity: number; amount: number }>;
  topItemsTotalQuantity: number;
  recentOrders: Array<{
    id: string;
    dailyNumber: number;
    createdAt: string;
    customer: string | null;
    method: 'UPI' | 'Card' | 'Cash' | 'Split';
    total: number;
    status: 'completed' | 'refunded' | 'open';
  }>;
}

export interface OutletToday {
  businessId: string;
  name: string;
  isOpenNow: boolean;
  bills: number | null;
  netSales: number | null;
  current?: boolean;
}

const HOURS = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
const TODAY = [2, 3, 5, 4, 3, 0, 0, 0, 0, 0, 0, 0];
const LAST = [1, 2, 3, 4, 2, 3, 4, 5, 6, 6, 4, 2];

export const HOME: Home = {
  asOf: '2026-10-28T14:32:00+05:30',
  isToday: true,
  firstOrderAt: '2026-04-02T11:05:00+05:30',
  sales: {
    netSales: 48395,
    previousNetSales: 41020,
    bills: 23,
    previousBills: 19,
    averageBill: 2104.13,
    previousAverageBill: 2158.95,
    itemsSold: 41,
    billSizes: { under1k: 8, to3k: 10, over3k: 5 },
    piecesReturned: 1,
    paidBy: { upi: 28140, card: 14460, cash: 5795 },
  },
  hours: {
    buckets: HOURS.map((hour, i) => ({ hour, orders: TODAY[i], previousOrders: LAST[i] })),
    currentHour: 14,
    tradingHours: { first: 10, last: 21 },
  },
  live: {
    openOrders: 2,
    drawer: {
      status: 'open',
      openedAt: '2026-10-28T10:02:00+05:30',
      openedBy: 'Priya',
      expected: 18450,
    },
    approvals: { expenses: 1 },
    lowStock: {
      count: 52,
      low: 4,
      out: 48,
      withoutLevels: 48,
      items: ['Anarkali Kurta · S / Mustard'],
    },
    transfers: { incoming: 1, from: 'DC Bhiwandi' },
    onDuty: { count: 3, names: ['Priya', 'Arjun', 'Meera'] },
    alterations: { dueToday: 2 },
  },
  topItems: [
    { key: 'i1', name: 'Anarkali Kurta', quantity: 7, amount: 17493 },
    { key: 'i2', name: 'Slim Fit Oxford Shirt', quantity: 6, amount: 10794 },
    { key: 'i3', name: 'High Rise Skinny Jeans', quantity: 5, amount: 11495 },
    { key: 'i4', name: 'Chiffon Dupatta', quantity: 5, amount: 3995 },
    { key: 'i5', name: 'Crew Neck Tee', quantity: 4, amount: 2796 },
  ],
  topItemsTotalQuantity: 41,
  recentOrders: [
    {
      id: 'o1',
      dailyNumber: 23,
      createdAt: '2026-10-28T14:26:00+05:30',
      customer: 'Kavya S.',
      method: 'UPI',
      total: 4998,
      status: 'completed',
    },
    {
      id: 'o2',
      dailyNumber: 22,
      createdAt: '2026-10-28T14:11:00+05:30',
      customer: null,
      method: 'Cash',
      total: 699,
      status: 'completed',
    },
    {
      id: 'o3',
      dailyNumber: 21,
      createdAt: '2026-10-28T13:58:00+05:30',
      customer: 'Rahul D.',
      method: 'Card',
      total: 7497,
      status: 'completed',
    },
    {
      id: 'o4',
      dailyNumber: 20,
      createdAt: '2026-10-28T13:40:00+05:30',
      customer: null,
      method: 'UPI',
      total: 1299,
      status: 'refunded',
    },
    {
      id: 'o5',
      dailyNumber: 19,
      createdAt: '2026-10-28T13:12:00+05:30',
      customer: 'Sneha P.',
      method: 'Split',
      total: 3598,
      status: 'completed',
    },
  ],
};

export const OUTLETS_TODAY: OutletToday[] = [
  { businessId: 'b-ahd', name: 'Ahmedabad', isOpenNow: true, bills: 31, netSales: 64210 },
  {
    businessId: 'b-and',
    name: 'Andheri',
    isOpenNow: true,
    bills: 23,
    netSales: 48395,
    current: true,
  },
  { businessId: 'b-pph', name: 'Pune Phoenix', isOpenNow: true, bills: 19, netSales: 41870 },
  { businessId: 'b-ban', name: 'Bandra', isOpenNow: true, bills: 17, netSales: 39940 },
  { businessId: 'b-thn', name: 'Thane', isOpenNow: true, bills: 12, netSales: 22576 },
  { businessId: 'b-pfc', name: 'Pune FC Road', isOpenNow: true, bills: 11, netSales: 19696 },
  { businessId: 'b-nsk', name: 'Nashik', isOpenNow: false, bills: 6, netSales: 9348 },
  { businessId: 'b-ngp', name: 'Nagpur', isOpenNow: false, bills: 4, netSales: 6798 },
];
export const OUTLETS_TOTAL = 252833;

/** A store that has never sold: first run. */
export const HOME_FIRST_RUN: Home = {
  ...HOME,
  firstOrderAt: null,
  sales: {
    netSales: 0,
    previousNetSales: null,
    bills: 0,
    previousBills: null,
    averageBill: 0,
    previousAverageBill: null,
    itemsSold: 0,
    billSizes: { under1k: 0, to3k: 0, over3k: 0 },
    piecesReturned: 0,
    paidBy: { upi: 0, card: 0, cash: 0 },
  },
  hours: {
    ...HOME.hours,
    buckets: HOME.hours.buckets.map((b) => ({ ...b, orders: 0, previousOrders: 0 })),
  },
  live: {
    ...HOME.live,
    openOrders: 0,
    drawer: null,
    approvals: { expenses: 0 },
    lowStock: { count: 0, low: 0, out: 0, withoutLevels: 0, items: [] },
    transfers: { incoming: 0, from: null },
    onDuty: { count: 0, names: [] },
    alterations: { dueToday: 0 },
  },
  topItems: [],
  topItemsTotalQuantity: 0,
  recentOrders: [],
};

/** A past day the store had no sales (it was shut for Diwali). */
export const HOME_EMPTY_DAY: Home = {
  ...HOME_FIRST_RUN,
  asOf: '2026-10-26T23:59:00+05:30',
  isToday: false,
  firstOrderAt: HOME.firstOrderAt,
};
