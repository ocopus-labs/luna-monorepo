# PRD open questions

> **2026-10-06: launch is restaurant-only (restaurant, cafe, bar, food_truck).** Answers about appointments, resources, commissions and services (e.g. Q16, Q27–Q29) stand, but the features they govern are deferred at launch (see [README.md](README.md) "Deferred at launch").

Collected from every PRD, each with a recommended answer. Questions marked **(you)** need a product decision. Everything else defaults to the recommendation unless overruled. Answered questions move to the Decisions table in `docs/api-audit/FIX-LOG.md`.

**Status 2026-10-06:** every **(you)** question is decided (marked "decided" below), and all other questions take their recommendation as the default.

## From PRD 06 (online ordering) / 10 (customers, loyalty, campaigns) / 19 (public site)

| # | Question | Recommendation | Needs |
|---|---|---|---|
| Q1 | Delivery location: lat/lng map pin, or pincode zones? Saved addresses have no coordinates today. | Map pin with lat/lng saved on the address. Polygon zones already exist (CUS-15 axes fix). | **Map pin (decided)** |
| Q2 | Store hours: server-computed open/closed, or hours + timezone for the client to compute? | Server returns `isOpen` / `nextOpenAt` in the business timezone; the client never computes it. | default |
| Q3 | "Start a new order" leaves an unpaid `pending_approval` order (no customer-cancel endpoint, CUS-13c). | Add customer cancel of unpaid orders and auto-expire unpaid online orders after N minutes (BE). | default (BE) |
| Q4 | Marketing consent per business, or per business and channel? | Per business **and** channel, timestamped with source. Email is the only channel at launch (SMS deferred); the channel dimension keeps the model ready for later channels. | default |
| Q5 | Self-report payment methods: UPI only, or card too? | UPI and bank transfer only. Card always goes through a gateway. | default |
| Q6 | Loyalty tier model: built-in thresholds or custom `/loyalty/tiers`? | Custom tiers (the table already exists). Built-in thresholds become the seeded defaults. | default |
| Q7 | Does `pointsExpiryDays` apply to points already earned? | New earns only. Existing points get no `expiresAt`. | default |
| Q8 | SMS opt-out ("STOP") handling | Depends on the SMS provider choice. The provider's inbound STOP webhook records the opt-out. | **Deferred with SMS (decided)** |
| Q9 | Data export/erase for the per-business `Customer` record at launch? | Yes, staff-initiated export and erase on request (DPDP/GDPR). Needs backend work. | **In launch scope (decided)** |
| Q10 | Who can record customer consent? | MANAGER+ (consent is a compliance record). | default |
| Q11 | Campaign scheduling in BE-20? | Yes. Scheduled send via the existing BullMQ queue, idempotent per recipient. | default (BE) |
| Q12 | Blog content at launch? | Ship only with approved posts; otherwise hide the route and its links. | **Hide unless approved posts (decided)** |
| Q13 | Sales email alongside `PUBLIC_SUPPORT_EMAIL`? | Add `PUBLIC_SALES_EMAIL` if one exists; otherwise use support. | **Fallback to support email (decided)** |
| Q14 | Display board "ready" window configurable? | Per-business setting, default 5 minutes. | default |
| Q15 | Add-on prices on `/pricing`: plans API or content? | Plans API (single source with billing). | default |

## From PRD 08 (catalog) / 09 (inventory) / 11 (team) / 12 (appointments)

| # | Question | Recommendation | Needs |
|---|---|---|---|
| Q16 | Menu gate: one decorator that picks `menu` or `services` by business type, or accept either slug? | Accept either slug (an any-of `@RequireBusinessFeature('menu', 'services')`). Simpler and type-agnostic. | default (BE) |
| Q17 | Is BE-43 (attaching modifier groups to items) in launch scope? | Yes. The modifier library is useless without it, and the order-item contract already accepts group options. | default (BE) |
| Q18 | Image storage provider and limits; client-side compression? | Cloudinary is already configured (`CLOUDINARY_*` env). Proposed: 5 MB limit, compressed client-side to a 1600 px WebP. | **Cloudinary, 5 MB, 1600 px WebP (decided)** |
| Q19 | Can STAFF "86" (mark unavailable) items? | Yes, via a narrow availability-only permission for STAFF. Other catalog writes stay MANAGER+, because cashiers need this mid-service. | default (BE) |
| Q20 | Does STAFF keep `waste` stock transactions (with a reason)? | Yes, with a required reason. Adjustments and receives stay MANAGER+. | default |
| Q21 | Supplier `taxId` (GSTIN)? | Yes, optional and validated per regime. Needed for GST input-credit records. | default |
| Q22 | Legacy free-text supplier names on POs | Auto-create supplier records per tenant, deduplicated by normalised name. `'auto-reorder'` becomes a source flag, not a supplier. | default |
| Q23 | "Save & send" as one create call with status `sent`? | Yes, one atomic call. | default (BE) |
| Q24 | Can managers assign `accountant`? | No. Managers assign staff only (VIEWER removed 2026-10-07): that matches the IDT-02 intent, and accountant carries `billing:refund`. | default |
| Q25 | Overnight shifts at launch? | Allow them, with a warning. Availability ignores them until SCH-19 is fixed. | default |
| Q26 | Clock in/out gated on `scheduling` or `team`? | `team` (attendance works without scheduling). | default |
| Q27 | Drag-to-move for `checked_in` bookings (chair change)? | Allow moving a `checked_in` booking to another chair or room at the same time only. Time changes stay scheduled/confirmed-only. | default |
| Q28 | Multi-service booking in launch scope? | No (P2). Book services separately. | default |
| Q29 | 60 s refetch for multi-device front desks until appointment socket events exist? | Add appointment socket events at launch (`appointment:created` / `appointment:updated` on the business room), with 60 s polling as the fallback. | default (BE) |

## From PRD 13 (finance) / 14 (analytics) / 15 (AI & API keys) / 17 (franchise) / 18 (admin & billing)

| # | Question | Recommendation | Needs |
|---|---|---|---|
| Q30 | (VIEWER removed 2026-10-07) VIEWER sees the payments list with customer names? (`GET /payments` has no role check) | No. Payments list is MANAGER+ and ACCOUNTANT. Add the role check (BE). Viewers see aggregate KPIs only. Refined 2026-10-06: STAFF keep an own-shift POS transactions view with masked customer data (PRD 03 POS-FR-74). | default (BE) |
| Q31 | Rejected expenses in the summary; self-approval of expenses (CAT-37) | Exclude rejected expenses from `totalAmount` and add `rejectedAmount`. **Block self-approval** (separation of duties). | default (BE) |
| Q32 | Single-day accounting exports (`start == end`)? | Allow them. | default (BE) |
| Q33 | STAFF (and formerly VIEWER) see revenue KPIs on the business dashboard? | Recommended: no. Revenue KPIs are MANAGER+ and ACCOUNTANT; staff see operational KPIs (orders, tables, queue). | **MANAGER+ and ACCOUNTANT only (decided)** |
| Q34 | Does a refund reduce the sale's period or the refund's period? | The refund's period, matching GST credit-note dating by `refundedAt`. Help text says so. | default |
| Q35 | Is `analytics` a core feature or a toggleable extra? | Core: always on. Plan tier limits report depth instead. | default |
| Q36 | STAFF see a read-only API-keys list? | No. Hide the page for STAFF and ACCOUNTANT (VIEWER removed 2026-10-07). | default |
| Q37 | AI disclosure acknowledgement: server consent record or per device? Key inactive reason? | Server-side consent record per user per business. Keys API returns `inactiveReason` (revoked / minter_removed / plan / business_status). | default (BE) |
| Q38 | Franchise `manager` merged into `viewer` (franchise-level role; since 2026-10-07 it no longer maps to a business role, so no location access); franchise analytics timezone; setup drafts across devices | Merge `manager` into `viewer`. Each location's own timezone, with aggregates by calendar date per location. Server-side setup draft (`incomplete` flag). | default (BE) |
| Q39 | Admin cancel options after BE-09; bulk ban; plan-targeted announcements; usage limit `0` | Offer both "at period end" (default) and "immediately". Bulk ban revokes sessions and audits each user. Drop plan-targeted announcements at launch. **Limit `0` = not included; `null` = unlimited.** | default (BE) |

## From PRD 03 (POS) / 04 (orders & KDS) / 05 (tables) / 07 (delivery)

| # | Question | Recommendation | Needs |
|---|---|---|---|
| Q40 | Does a loyalty redemption count toward the 20 % STAFF discount cap? | No. Redemption is a payment-like credit bound to the order (BE-POS-01), not a discount. | default |
| Q41 | In-place manager override for `DISCOUNT_REQUIRES_MANAGER` (PIN/token)? | Recommended: yes, a manager PIN approval at the till via a short-lived server token, audited. Cashiers otherwise stall the queue. Needs BE. | **Manager PIN (decided)** |
| Q42 | `print-kot` endpoint for the first KOT print? | Yes. First print is `print-kot`; `reprint-kot` stays audited as a reprint. | default (BE) |
| Q43 | Who clears a "don't charge again" guard; store pending gateway attempts server-side? | Store pending gateway attempts on the server (per order) so every device sees them. Cleared automatically on definitive failure or settlement; manual clear is MANAGER+ and audited. | default (BE) |
| Q44 | Offline cash intent out of launch? | Yes, out. Offline orders queue without payment, and are paid after sync. | default |
| Q45 | `milkTypes` on menu items vs the order-item contract | Migrate it into a regular modifier group and drop the bespoke field. | default (BE) |
| Q46 | VIEWER sees customer names in transactions? | Moot: VIEWER role removed (decision 2026-10-07). | dropped |
| Q47 | Do staff quote/create paths validate coupon codes? | Yes. Same coupon validation and per-customer limits as online, inside the order tx. | default (BE) |
| Q48 | POS delivery order type depends on the `delivery` feature? | Yes. | default |
| Q49 | Receipt per payment or per order? | Add a per-order receipt listing every payment; keep the per-payment receipt. | default (BE) |
| Q50 | Do POS delivery orders charge the zone fee? | Yes. Same zone/fee engine as online (BE-24); staff may override with MANAGER+. | default |
| Q51 | Idempotency key on refunds? | Yes (P0). Client key per refund attempt. | default (BE) |
| Q52 | STAFF mark items `served` from the KDS? | Yes. | default |
| Q53 | KDS shows `pending_approval` tickets? | No. Only accepted orders reach the kitchen. | default |
| Q54 | Merge semantics | Merge is refused when the source has payments (already enforced). Returns the target order; the source is cancelled and its table freed. | default |
| Q55 | Drag-and-drop floor plan at launch? | Recommended: yes for restaurants (dine-in core). It's a contained packages/ui feature. | **Yes, for restaurants (decided)** |
| Q56 | Capacity/party size/notes limits | 1–50 seats, party 1–50, notes 500 chars. Enforce in DTOs (BE). | default (BE) |
| Q57 | Regenerating a table QR breaks printed codes? | Make QR URLs stable per table. Regenerate only on explicit "rotate", with a warning. | default |
| Q58 | Waitlist party seated at a table with no order | The table becomes `occupied` (session started). | default |
| Q59 | One-off cleanup of duplicate delivery rows before launch? | Yes, as a migration script in PRE-DEPLOY-CHECKS. | default |
| Q60 | Reassigning a driver | A reassign endpoint (atomic, audited). | default (BE) |
| Q61 | Overlapping delivery zones | Reject in the backend (400 with the overlapping zone). | default (BE) |
| Q62 | Do delivery tracking tokens expire? | Yes, 7 days after delivered/cancelled. | default (BE) |

## From PRD 00 (foundations) / 01 (auth) / 02 (onboarding) / 16 (settings)

| # | Question | Recommendation | Needs |
|---|---|---|---|
| Q63 | Can `franchise_owner` change features (enable, disable, type-change preview)? | Yes. Add `FRANCHISE_OWNER` to the three feature routes. | default (BE) |
| Q64 | Source of the capability map's route data and the API contract | Decided in the monorepo plan: Nest-exported route metadata at build time plus a contract generated from shared zod schemas (packages/validation is the single source for DTO rules). | monorepo plan |
| Q65 | Service charge: percent only, or percent or fixed? | Percent only at launch (0–100, 2 dp), per order type optional. | default (BE-05) |
| Q66 | POS tender list from `settings.paymentMethods`? | Yes. One shared value set (`cash`, `card`, `upi`, `digital`), and onboarding writes the same values. | default |
| Q67 | Can accountants export tax reports (BE-30)? | Yes. GST export is MANAGER+ and ACCOUNTANT. | default (BE) |
| Q68 | Marketing email: consent record or `marketingEmails` preference as the source of truth? | The consent record; the preference toggle writes consent. | default |
| Q69 | Account deletion: does a founding franchise owner block it? Does creating a business cancel a pending deletion? | Yes and yes: founding owner of an active franchise blocks deletion, and creating a business cancels a pending deletion (with notice). | default (BE) |
| Q70 | Profile photo: URL-only or avatar upload? | Upload via the same image endpoint as the catalog (BE-CAT-02 / Q18). | default |
| Q71 | Countries at launch | India only (decided). | **India only (decided)** |
| Q72 | Offline capture of cash payments at launch | No (consistent with Q44). | default |
| Q73 | Number formatting locale | `en-<business country>` (e.g. `en-IN` lakh grouping for India). | default |
| Q74 | API-key permission-to-scope mapping/labels endpoint | Yes. The server exposes labels and grouping for permissions and scopes (one source, no client copy). | default (BE) |
| Q75 | Do platform-collect deployments count as "gateway ready"? | Superseded: platform collect was removed (BE-RZP-20). Only the business's own keys count. | user decision (2026-10-11) |
| Q76 | 2FA "trust this device" period | 30 days, revocable from the sessions list. | default |
