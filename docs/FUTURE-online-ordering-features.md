# Online-Ordering — Feature Gap vs. Swiggy/Zomato

Saved 2026-04-19, after shipping customer auth. Backlog of UX features that close the gap toward a marketplace-grade experience. Not a commitment — a reference list to pick from.

## 🔥 High-impact — biggest UX jumps

1. **Live order tracking** — status stages ("Received → Preparing → Out for delivery → ETA 8 min") with a map when delivery is active. Customers currently have no visibility after placing an order.
2. **Real SMS + push notifications** — status updates, ready pickup, offers. Needs MSG91/Twilio for SMS (plug into existing `SmsSender` port) and Firebase Cloud Messaging for web push.
3. ~~**Saved addresses with labels**~~ — ✅ **Shipped 2026-07-14** (backend PR #24 / frontend PR #10). Home/Work/Other, CRUD + set-default in the account page, selector at checkout that prefills the default. `EndCustomerAddress` table added. Not yet done: pin-on-map picker (lat/lng columns exist, UI is text-only for now).
4. **Mobile app** — currently web PWA. Native iOS/Android (Capacitor / React Native wrapper, or rebuild) for install-ability, push reliability, app-store presence.
5. **Reviews + ratings + food photos** — per menu item. Big conversion lift. Schema: new `MenuItemReview` table scoped by restaurant + customer.
6. ~~**Reorder button**~~ — ✅ **Shipped 2026-07-14** (backend PR #24 / frontend PR #10). "Order again" on every past-order row; backend reconciles items against the current menu (live price/availability), hydrates the cart, warns about unavailable items.
7. **Coupons / promo codes** — flat discounts, first-order freebies, percent-off codes. Schema: new `Coupon` + `CouponRedemption` tables.

## 🎯 Medium-impact

8. **Menu with better visuals** — hero images per item, badges ("Bestseller", "Spicy", "Chef's pick"), veg/non-veg filters, optional calorie info.
9. **Scheduled orders** — "deliver at 8 pm tonight". Order row gets a `scheduledFor` timestamp; kitchen queue respects it.
10. **Item customization surfaced online** — "no onion", "extra cheese", size choices. Partially exists in POS; needs exposure on the online menu.
11. **Cart value-adds** — "add ₹40 more for free delivery", "people also ordered...", upsell modifiers.
12. **Favorites / save items** for quick access.
13. **Referral program** — "refer a friend, both get ₹100". Schema reuses existing loyalty models (there's already a `LoyaltyReferral` model).
14. **Platform-wide loyalty tier** (Silver / Gold / Platinum) in addition to per-restaurant points — applies when a customer orders across restaurants on the platform.

## 🧩 Foundational — needed before other features fully shine

15. **In-app support / chat** — "my food is cold" flow → refund/credit workflow for staff.
16. **Delivery partner tracking + ratings** — only relevant if delivery is done in-house.
17. **Search with typo tolerance** — "manchurian" → "gobi manchurian". Postgres `pg_trgm` or an external search index.
18. **Personalized home screen** — "Based on your last order", "Trending near you". Requires lightweight recommender.
19. **Payment polish** — UPI autopay, saved cards, wallet balance, cash on delivery. Current backend supports Razorpay/Stripe; needs more UX around saved instruments.
20. **Restaurant listing / discovery page** — only relevant if scaling to multi-restaurant marketplace; single-tenant sites don't need it.

## 💎 Polish

21. **Skeleton loaders, page transitions, haptic feedback** on mobile.
22. **Offline cart** — PWA service worker already helps here; extend to draft orders.
23. **Rate order + tip the staff** after delivery.

## Quickest wins to start with

Picking 3–4 that move the needle most for a single-restaurant site:

- **Live order tracking** (high perceived value, moderate effort)
- **Push/SMS notifications** (reuses `SmsSender` port + adds FCM)
- ~~**Saved addresses**~~ ✅ shipped 2026-07-14
- ~~**Reorder button**~~ ✅ shipped 2026-07-14

Those four alone close ~60% of the perceived gap with Swiggy for a single-restaurant ordering site. The rest (discovery feed, platform-wide loyalty, delivery partner ops) only matter if you go multi-restaurant marketplace.

---

**Related:** customer auth (shipped, see `docs/plans/2026-04-19-online-ordering-customer-auth.md` + `docs/ROLLOUT-customer-auth.md`).
