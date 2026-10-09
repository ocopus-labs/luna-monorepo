export interface CustomerAddress {
  street?: string;
  city?: string;
  state?: string;
  postalCode?: string;
}

export interface CustomerStats {
  /** Active + inactive (erased and merged rows are not customers any more). */
  total: number;
  active: number;
  inactive: number;
  /** Created since the start of this month in the business timezone. */
  newThisMonth: number;
  /** % of customers with a completed order in the last 90 days who had 2+. */
  returning90dPct: number;
  /** Customers with email marketing consent `granted`. */
  emailSubscribers: number;
  /** Customers with a loyalty account; null when loyalty is off. */
  loyaltyMembers: number | null;
  /** Possible duplicate pairs (same email, or same name + phone last 4). */
  possibleDuplicates: number;
}

export interface CustomerWithOrderStats {
  id: string;
  name: string;
  phone: string;
  email?: string;
  totalOrders: number;
  totalSpent: number;
  lastOrderDate?: Date;
}
