import type { BusinessContext } from '@ocopus/client-core';
import {
  ORDER_TYPE_LABELS as DOMAIN_ORDER_TYPE_LABELS,
  type CapabilityReason,
  type OrderType,
} from '@ocopus/domain/browser';
import { tenantBase } from '$lib/tenant/paths';

/**
 * What the caller may do on the till (PRD 03 §2), worked out on the server
 * (`$lib/access/pos-access`) from the generated capability map, so the
 * manifest never reaches the browser, and sent to the page as plain flags.
 */
export interface PosAccess {
  /** Quote and create orders; when false, `reason` says which state to render. */
  readonly sell: boolean;
  readonly reason: CapabilityReason | null;
  /** Record manual payments (cash, card, UPI, split). */
  readonly pay: boolean;
  /** Order types on offer, in order; the first is the default (POS-FR-27). */
  readonly orderTypes: readonly OrderType[];
  /** Dine-in table picker and session start (`tables` feature). */
  readonly tables: boolean;
  /**
   * CQ-23 (PD-15): a café without tables offers dine-in as "Eat here":
   * no table, charged at once like a takeaway, made by the kitchen.
   */
  readonly eatHere: boolean;
  /** Find and quick-add a customer. */
  readonly customers: boolean;
  /**
   * The `loyalty` feature is on and the caller reads a customer's points
   * (customers-brief §5.3): the bill shows them, and Redeem when the quote
   * says the programme lets the till take points (POS only, D5).
   */
  readonly loyalty: boolean;
  /** The `coupons` feature is on: "Apply coupon" on the bill, with the applicable list. */
  readonly coupons: boolean;
  /** Ask a manager to approve a STAFF discount by PIN (BE-POS-03). */
  readonly managerApproval: boolean;
  /** Or ask an owner or manager to approve it from their phone (BE-NAT-01, NAT-08). */
  readonly remoteApproval: boolean;
  /** The caller is capped at the STAFF discount limit. */
  readonly staffDiscountCap: boolean;
  /** Toggle favourites. */
  readonly favorites: boolean;
  /** "Mark sold out" / "Mark available" on a tile (MANAGER+, POS-FR-75). */
  readonly toggleAvailability: boolean;
  /** Link to the POS tab editor (MANAGER+, POS-FR-09). */
  readonly editLayout: boolean;
  /**
   * ORD-5: take a return credit as a payment (read its balance, STAFF+).
   * Online only: the server holds the credit.
   */
  readonly returnCredit: boolean;
  /**
   * RX-31: put what is due on the customer's account (STAFF+; the server
   * checks the credit limit). Online only.
   */
  readonly onAccount: boolean;
  /**
   * RX-48: pay from the bill's customer's store credit (read their balance,
   * STAFF+; the server checks it under the wallet's lock). Online only.
   */
  readonly storeCredit: boolean;
  /** RX-48: take a gift voucher by its code (STAFF+). Online only. */
  readonly giftVoucher: boolean;
  /** RX-48: sell a gift voucher from the till (STAFF+). Online only. */
  readonly sellVoucher: boolean;
  /** RX-49: take a sold garment in for alteration (STAFF+, `alterations` on). Online only. */
  readonly alterations: boolean;
  /** UPI QR from `POST …/qr/payment`. */
  readonly upiQr: boolean;
  /** The open-orders list (`GET …/orders/active`). */
  readonly openOrders: boolean;
  /** Add a round to an open order (`POST …/orders/:id/items`). */
  readonly addRounds: boolean;
  /** Print the KOT from the server (`POST …/orders/:id/print-kot`). */
  readonly printKot: boolean;
  /** Send the receipt by WhatsApp or email. */
  readonly sendReceipt: boolean;
  /**
   * A manager's audited "Open drawer" with no sale (`POST …/cash-drawer/no-sale`,
   * tauri-offline-brief §3.10). Offered only on a device with a drawer on its
   * receipt printer.
   */
  readonly openDrawer: boolean;
  /**
   * CQ-3: the till reads whether a drawer is open and whether cash needs one
   * (`GET …/cash-drawer/status`) and may open it in place, counting the float
   * (`POST …/cash-drawer/open`, STAFF+). Optional so a saved access object
   * from an older build reads as false.
   */
  readonly cashDrawer?: boolean;
  /** The caller may switch features on (for the "turned off" state). */
  readonly canEnableFeature: boolean;
  /**
   * RX-19: the shop till's Return (the return sheet, the bill found by
   * scanning its invoice barcode). Retail layout, and MANAGER+ or STAFF with
   * a staff return limit set.
   */
  readonly returns: boolean;
  /** RX-19: the most this caller may give back on one bill (earlier returns on it included); null = no cap. */
  readonly returnLimit: number | null;
  /**
   * Scan to add: an unknown code on the till offers "Add a product with this
   * barcode" (`catalog.items.create`, MANAGER+). Optional so a saved access
   * object from an older build reads as false.
   */
  readonly addProducts?: boolean;
}

export interface PosPage {
  readonly businessId: string;
  readonly businessName: string;
  /** The business logo (Cloudinary URL), or null. */
  readonly businessLogo?: string | null;
  readonly businessType: string;
  readonly userId: string;
  readonly staffName: string;
  /** `/{type}/{slug}` */
  readonly tenant: string;
  readonly currency: string;
  readonly timezone: string;
  readonly access: PosAccess;
  /** The caller's business role (the offline sync sheet: managers discard). */
  readonly role?: string | null;
  /**
   * QA P1-8: the business's starting order type (`settings.defaultOrderType`,
   * else by type: a cafe or food truck takes away). The till's own last pick
   * wins on that device.
   */
  readonly defaultOrderType?: OrderType | null;
  /** CQ-22 (V-26): ask a member on the time clock to clock in before the first sale. */
  readonly clockInBeforeSale?: boolean;
}

export function posPage(data: {
  outcome: string;
  context?: BusinessContext;
  pos?: PosAccess | null;
  user: { id: string; name: string };
}): PosPage | null {
  if (data.outcome !== 'ok' || !data.context || !data.pos) return null;
  const b = data.context.business;
  return {
    businessId: b.id,
    businessName: b.name,
    businessLogo: b.logo ?? null,
    businessType: b.type,
    userId: data.user.id,
    staffName: data.user.name,
    tenant: tenantBase(b.type, b.slug),
    currency: b.currency,
    timezone: b.timezone,
    access: data.pos,
    role: data.context.role ?? null,
    defaultOrderType: b.defaultOrderType ?? null,
    clockInBeforeSale: b.clockInBeforeSale === true,
  };
}

/** English words per order type (ORD-1: the domain's table, incl. Counter and Service). */
export const ORDER_TYPE_LABELS: Readonly<Record<OrderType, string>> = DOMAIN_ORDER_TYPE_LABELS;
