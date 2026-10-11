# Online ordering, QR table ordering and customer accounts: design brief

- **PRD:** [06-online-ordering-customer-accounts.md](../prd/06-online-ordering-customer-accounts.md), with the order tracker overlap in [19-public-site-tracking.md](../prd/19-public-site-tracking.md) (anonymous route rules, `Referrer-Policy: no-referrer`, `noindex`, maintenance return path).
- **Builds on:** [00-foundations.md](../prd/00-foundations.md) §5 (customer client, never the staff session), §7 (codes), §8 (attempt keys, gateway state machine), §10 (offline), §11 (storage hygiene), §13 (design system).
- **Patterns reused:** POS (`apps/web/src/lib/pos`, `packages/client-core/src/pos` cart and choices), payment (`apps/web/src/lib/payment`, `client-core/orders/gateway-attempt.ts`), orders/KDS status vocabulary (`@ocopus/domain` `orders.ts`, `order-flow.ts`), and the tables floor (QR table tokens, `TABLE_QR_INVALID`).
- **Status:** decisions taken (section 9). The three open questions were answered by the user on 2026-10-07 (section 10).

This is the restaurant's own store, shown to its own customers. It should feel like the restaurant, not like our admin app: the restaurant's name and logo lead every screen, the per-business palette is the only accent, and our product appears once, small, in the footer.

---

## 1. Research

### 1.1 Sources

Refero has no Swiggy, Zomato main-app, Toast, Square Online, Sunday, me&u or Petpooja screens. The closest Indian reference it has is **District** (Zomato's dining app), which uses ₹, the veg mark and Zomato's "ADD" stepper. Most of the screen evidence is **Uber Eats** (iOS and web), **DoorDash** (web), **Drinkit** (a premium café pickup app) and **REKKI**. Sunday, me&u (Mr Yum) and Petpooja come from their published product pages. Toast and Square Online points are from product knowledge and weren't re-verified.

| Refero screen | Product | What we took |
|---|---|---|
| `08e876fe-7af9-4112-ac45-a8cc40590687`, `d04b95fd-8023-4819-8e10-7edf4a5286f7` | District (India) | Item rows: text left, ~100 px photo right, "ADD" pill straddling the photo's bottom edge that turns into `− 1 +`; veg dot; struck-through MRP; sticky cart bar "₹522.50 · 1 item · Proceed". |
| `f02cdb4a-aac9-4f99-ad71-d91ace8d0f1f`, `7bee1921-557c-436b-976a-eed3070730e6` | Uber Eats | Brand header, meta line (rating, distance, open state), Delivery / Pickup segmented control, sticky category tabs with a 3 px active underline, floating "View cart (2)" pill. |
| `a657321b-f43d-4e67-8553-8602805b0076`, `e5c92cd7-be34-4427-bdbe-a450e943aec7` | DoorDash / Uber Eats web | Desktop: left category list with an active bar, menu centre, persistent cart rail right. Logo circle overlapping the header. |
| `8e0f2324-90d5-45a0-bd39-1032570c094f`, `f3051243-36cb-485b-b255-04a5342a0987` | Uber Eats | Item sheet: group header with a "Required" chip that turns success when met, radio rows for pick-one, checkbox rows with "+₹40" deltas, sticky "Add 1 to cart · ₹169" CTA. Closed store: CTA becomes a flat "Closed". |
| `e91d176a-0c10-4be3-a8c8-3faa7042ecbe`, `54e7d0e1-733d-4f68-8876-8989a67cd2f1`, `da13abf9-f352-4326-80f6-132566417684` | Drinkit | Sold out: faded to ~40 % with a label, moved to the end of the group. Closed: a full-width "We open at 7:00 AM" banner on the cart and a disabled "Not open yet" CTA. Floating cart pill with the total. |
| `7cbc0816-af93-49c2-9362-f8529ca7e478` | Uber Eats | Cart: restaurant name as H1; modifiers listed under the line ("Size: Large · Cheese"); `−` becomes a trash icon at 1. |
| `eba11515-1327-4428-b83f-98b4db5f25cd`, `852e1046-20b6-44aa-b998-c64494b8430f` (flow **10155**), `89d63228` | Uber Eats / DoorDash | Checkout is rows and dividers, not cards. Promo is one row. Bill rows with a bold Total. A blocker banner right above the CTA, and the CTA label says what will happen. Invalid promo is inline text under the field, never a toast. |
| `2613055d-8a38-4844-a97c-1c1f7f1dde46` (flow **12834**) | District | The Indian coupon pattern: show the saving in rupees ("₹125 saved"), not only "applied". |
| `9d6b93da-a55a-4b90-8718-feb8df01c94e`, `472b4944-38e2-4bbe-8a16-4bc74db9ee50` | Uber / Uber Eats | Address pin: map with a labelled pin, "Confirm the spot" sheet. Out of range: a sentence plus one alternative ("Switch to pickup"). |
| `b79b0603-6b99-44a7-bc75-4ce1ced07439` | DoorDash | Tracking: the status is the H1 ("Preparing your order"), a 4-node stepper, collapsible order details, call the store, totals. |
| `9dc5eda0`, `c0ce5128` (flow **2892**) | Instagram orders | Vertical status timeline where the current step carries the inline action ("Mark as paid"), then a "waiting for confirmation" state; "Cancel order" is a quiet destructive text link at the bottom. Maps onto "I've already paid" and "Cancel order". |
| `7999517c`, `e9db6db0`, `eda9beab`, `cbe84091` | REKKI, Instacart, Starbucks | Order history: one row per order that expands to its lines; "Add all to cart" (reorder) and "Rate" as row actions; an empty history is one sentence. |

| Product (web) | What we took |
|---|---|
| **Sunday** (sundayapp.com) | QR = the table is known; never ask for it. No app, no sign-up before paying. Scan → menu → pay → review in as few steps as possible. |
| **me&u / Mr Yum** | Photos first, dietary filter, optional account offered *after* the order ("save your details for next time"). |
| **Petpooja Scan & Order** | At the end the diner picks **Pay at counter** or **Pay online**; sold-out toggles reach every phone immediately; staff validate each QR order before the KOT fires. Our `pending_approval` "Waiting for the restaurant to accept" is the same step and is reassurance, not an error. |
| **Swiggy / Zomato** (known patterns) | Veg / non-veg mark on every item (expected by Indian diners); "Veg only" switch beside search; "Customisable" under the ADD button; bill details with GST shown as one line; coupons as savings in ₹. |
| **Toast / Square Online** | The storefront is the restaurant's site: their name, logo and colour; "Powered by" tiny in the footer; hours and address in one store-info block; order-ahead blocked outside hours with the next opening time. |

### 1.2 What we're avoiding

- Bordered, shadowed boxes around every section. Checkout and tracking are rows, hairlines and whitespace. The only cards are the menu's photo tiles (a discrete, tappable object) and selectable payment options (radio cards).
- Gradient promo banners, confetti, emoji, "Woohoo!" modals. Order placed is calm: a status sentence and a number.
- Badge soup. Each item gets the veg mark plus at most one tag (Bestseller *or* Spicy *or* New).
- Toasts for errors. Errors sit where they happened: under the field, on the cart line, above the CTA.
- Asking a QR diner for their table, a login or a phone number before they can browse.
- A platform look: no app sidebar, no "dashboard" type, our brand not in the header.

---

## 2. Routes and flows

All of these are anonymous routes (PRD 19 §3). They never call the staff session; customer identity is the customer Better Auth session (`customer.session_token`) read through the customer client. They live in a new route group **`(store)`** with its own minimal layout (no tenant shell), and send `noindex` everywhere plus `Referrer-Policy: no-referrer` on the tracker (tokens are bearer secrets).

| Route | Screen | Data |
|---|---|---|
| `/order-online/:slug` | Storefront: header, order type, menu, cart | `GET /order-online/:slug/config`, `…/menu`; `POST …/quote` for the cart |
| `/order-online/:slug/checkout` | Checkout: contact, address + pin, coupon, bill, payment, place | `POST …/quote`, `…/checkout` (+ idempotency key), gateway routes |
| `/order-online/:slug/account` | Account: profile, addresses, orders, loyalty, devices, privacy | `/customer-auth/me/**`, `/order-online/:slug/me/reviews` |
| `/order/:slug/:table` (`?t=` QR token) | QR menu and cart | `GET /public/order/:slug`, `…/menu`; `POST …/quote` |
| `/order/:slug/:table/checkout` | QR details + place (then straight to the tracker; paid at the end, qr-ordering-simple-brief) | `POST …/place` (+ key) |
| `/order/track/:token` | Tracker (QR and online) | `GET /public/order/track/:token` (polled), `…/cancel`, `…/payment`, `…/feedback`, Dodo pay |

### 2.1 Online: takeaway / delivery

```
Storefront ──add──▶ Item sheet (options) ──▶ cart bar ──▶ Checkout
   │ closed → banner "Opens at 11:00", browse + cart allowed, Checkout disabled
   ▼
Checkout: [sign-in gate if authEnabled] → contact → (delivery) address + pin
         → coupon → bill (server quote) → payment method → Place
   │ cash / pay on pickup ─────────────────────────────▶ Success → Tracker
   │ Razorpay → order created → Razorpay sheet → verify (retry ladder) ─▶ Success
   │ Stripe   → order created → Payment Element → "Confirming payment" until paid
   └ Dodo     → order created → redirect → tracker in "Confirming payment"
```

Every retry of a Place uses the same idempotency key (ONL-FR-26). Once the order exists, payment retries and gateway switches use that order; "Start a new order" offers to cancel the unpaid one first (ONL-FR-27, -67).

### 2.2 QR table

```
Scan → /order/cafe/12?t=… → Menu (table chip "Table 12") → cart → Details (name, phone)
     → "Send order to the restaurant" (key) → Tracker ?placed=1 "Sent to the restaurant"
     → staff (STAFF+) Accept → "Accepted" → Preparing → Served
     → from Accepted, the tracker's pay section: Pay by UPI (QR for the balance) · Pay online · or the counter
```

Updated 2026-10-11 (`qr-ordering-simple-brief.md`): no pay step at checkout, no prepay, no "I've paid" self-report on table QR. Guests pay at the end; staff record the payment.

The table token is checked when the page loads (BE-OO-18), so a rotated or stale QR says so before the diner builds a cart. The same check says whether the table is seated, needs a PIN or is paused (BE-OO-25..29, §7.1), so "Ask a staff member to seat you" shows before the cart, not at Place.

### 2.3 Tracker

Status sentence H1, then a vertical stepper (Waiting for the restaurant → Accepted → Preparing → Ready → Served / Out for delivery → Completed), then payment, then the order. Inline actions on the payment step: **Pay now** (Dodo, only when it can work), **I've already paid** (self-report). **Cancel order** is a quiet destructive text link while it's still allowed. Feedback (1–5 + comment) appears at ready / served / completed, once.

### 2.4 Sign-in and account

Google only at launch (SMS deferred). Guest checkout is the default when `authEnabled=false`; after a guest order the success screen offers "Sign in with Google to track orders and earn points" — never before browsing. With `authEnabled=true` the checkout opens a non-dismissible sign-in gate (only "Back to menu") after the session resolves. A customer 401 reopens the gate in place and retries with the same attempt key; it never goes to the staff `/login`.

---

## 3. Layout

### 3.0 The target look: U01 (user reference, 2026-10-07)

[`design-refs/online-ordering/U01-thekitchen-mobile.png`](../design-refs/online-ordering/U01-thekitchen-mobile.png) is the target. Where it disagrees with the research in §1 (the Zomato-style rows), **U01 wins**. What it sets:

- Monochrome: near-black, white and soft grey, with **one accent** (the business palette's `primary`) used sparingly: the cart pill, progress and active state. Big radii (24–32 px blocks, full pills), generous whitespace, a strong wordmark, real food photos with a good fallback.
- A **dark, rounded header block** with the restaurant's name as a big wordmark (logo when there is one), the cart pill on the right in the accent with the item count, and the search field inside it. The content sits below on a light surface with a big top radius.
- **Quick actions** under the header as hairline-divided rows with icons: "Repeat last order" (signed-in customers with a past order, via BE-OO-15 reorder) and "Surprise me". "Help me choose" (the Question 1/8 quiz) is **deferred** (D21): noted, not built.
- **Category chips with icons** and a "View all →" link.
- **"Recommended for you"**: two-up photo cards (the photo on a soft round plate, name, price) for featured or popular items. The full menu below keeps rows (photo right, ADD) so a long Indian menu stays scannable.
- A **floating, dark, centred cart pill** ("Check out · 2 items · ₹480") above the bottom edge, instead of a full-width bar.
- **Item detail** as a full-height sheet with a grab handle: a large hero photo on a soft surface, title and portion, tag chips with icons (Veg / Non-veg, Spicy, …), optional nutrition (only when the data exists; it doesn't today), description, then the modifier groups separated by hairlines, and a sticky bar with a quantity stepper and one dark "Add to cart ₹price" pill.
- **Tracking**: for delivery orders a Leaflet map on top (the drop area, BE-OO-31); a dark bottom sheet with the estimate, a one-line status and an **icon stepper with dotted connectors** (placed → cooking → on the way → done); a courier row with call when a rider is assigned. Pickup and dine-in get the same sheet without the map.

### 3.1 375–430 px (the design target)

**Header block** (`bg-foreground text-background`, dark pair `dark:bg-card dark:text-foreground`, `rounded-b-[2rem]`): top row with the wordmark (24/28, semibold, tight tracking; the logo image when the business has one) and the cart pill (`bg-primary text-primary-foreground`, 44 px tall, cart icon + count) on the right. Under it, the status line in 13 px at 70 % ("Open · closes 11 pm · ~25 min", or "Closed · opens 11:00 am" with a warning dot) and, for QR, "Table 12 · Dine in". Then the search field inside the block (`Input`, 48 px, `bg-background/10`, placeholder "Search for something tasty…"). Online only: the Takeaway | Delivery segmented control sits on the light surface right under the header (hidden with one accepted type).

**Quick actions** (light surface, rounded 24 px, hairline dividers, 52 px rows, icon + label + chevron): Repeat last order (signed in, with a past order here), Surprise me (opens a random available featured item). Hidden when neither applies.

**Top categories**: section title 17/24 semibold with "View all →" (opens the full category list). Chips are `CategoryChip size="pill"` with an icon per category (coffee → cup, tea → tea, dessert → dessert, drinks → bottle, else dish), horizontally scrolling, 44 px tall; tapping one scrolls to its section and the chip stays active.

**Recommended for you**: up to 6 items (tagged bestseller/popular/chef first, then the best rated, then items with photos), two-up cards (`bg-muted`, radius 28, the photo as a 120 px circle on a soft plate, name 2 lines, price, a round + button bottom-right, ≥ 44 px). Without photos the card shows the item's initial on the plate.

**Full menu**: sections with an 18/24 title, rows separated by hairlines: veg mark, name, price, rating, two-line description, and a 96 px rounded photo on the right with the ADD pill (or `QuantityStepper`) straddling its bottom edge; "Customisable" under it. Sold out: dimmed with "Sold out", sorted last.

**Cart pill** (only with items): fixed, centred, 16 px above the safe area, `bg-foreground text-background` (dark pair), 56 px, full pill: "Check out · 2 items" left, the total (quote, or "₹480 + taxes" before it lands) right. Closed store: "Closed · opens 11:00 am".

**Item sheet**: full-height `Sheet` from the bottom with a grab handle; hero photo on `bg-muted` (4:3); title 22/28, portion when known; tag chips (`Badge` with an icon: Veg/Non-veg, Spicy, Bestseller); description; groups (title + rule badge, radio or checkbox rows at 52 px with "+₹40" deltas, hairlines between groups); leave-out and a note; sticky bar: `QuantityStepper` in a muted pill + a dark "Add to cart · ₹420" pill button.

**Cart / checkout**: the same light surface; sections separated by hairlines, not boxes; the bill as rows with **To pay** bold; payment choices as radio cards (the one place cards are right). Sticky bottom: the dark pill "Place order · ₹520" with any blocker as a one-line `Alert` above it, and the button says why when disabled.

**Tracker**: delivery: a Leaflet map (top 45 %) centred on the drop area with a marker. Then a dark sheet (`bg-foreground text-background`, dark pair, `rounded-t-[2rem]`) with "Estimated ready / delivery time" (from the prep estimate or the zone estimate), the one-line status, and the four icon steps (receipts → kitchen → delivery / takeaway / served → check-circle) joined by dotted connectors, the current one in the accent. Below the sheet on the light surface: payment state with its inline actions (Pay now, I've already paid), the courier row (name, call), the order lines and bill, Cancel order as a quiet destructive link, and feedback once done.

**Account**: the same header block (wordmark + "Your account"), then divided sections on the light surface.

### 3.2 768 px

The same header block, constrained to a 720 px column with the light surface under it. Recommended cards three-up; menu rows in two columns. The item sheet becomes a centred sheet (max 36 rem, rounded on all corners). The cart pill stays.

### 3.3 1280 px

The header block spans the page (content max 1200 px). Below it, two zones: the menu (quick actions, categories, recommended four-up, two-column rows) and a **sticky cart rail** (360 px) on the right: the restaurant name, lines with steppers, the bill and a dark "Check out" pill. The floating cart pill is hidden. Checkout: form left (max 640), sticky bill + Place rail right. Tracker: the map on the left two-thirds, the status sheet and details in a right column.

### 3.4 Brand

- **Accent** = the business palette (`settings.palette`: ledger / graphite / stone) set on `<html data-palette>` by the store loads, so `primary` is the restaurant's colour. Used only for the cart count pill, the current step, active chips, ADD text and links. Never for large fills.
- **Identity**: the wordmark (or logo) leads every screen. Our name appears once, "Powered by …" 12 px muted in the footer.
- **Imagery**: real photos at 1:1 / 4:3, `object-cover`, on soft `bg-muted` plates. No stock icons as food. Without a photo: the item's initial on the plate in the muted foreground.
- **Type**: Inter, semibold display weight with tight tracking for the wordmark and titles, tabular numbers for money.
- **Dark mode**: the dark blocks become `bg-card` on a near-black page so they still read as blocks; tokens only; the veg mark keeps its colours.

---

## 4. States

| State | Where | Behaviour |
|---|---|---|
| Loading | all | Structure-mirroring `Skeleton` inside a `Section`: header block, chip rail, 4 item rows with a photo square. Tracker: status line + stepper skeleton. Never a spinner page. |
| Not found (404) | storefront, QR, tracker | "We couldn't find this restaurant" / "We couldn't find this order", with a link home. |
| Online ordering off (`ONLINE_ORDERING_DISABLED`) | storefront | "Online ordering isn't available right now. You can still visit or call the restaurant." No menu. |
| Self-order off (`SELF_ORDER_DISABLED`) | QR | "Ordering from the table isn't available here. Please order with the staff." |
| Suspended (403 `BUSINESS_SUSPENDED`) | all | "This restaurant isn't taking orders." |
| Network / 5xx | all | `ErrorState` with Retry; the tracker keeps the last data and shows "Can't refresh, retrying". |
| Empty menu | storefront, QR | "The menu isn't ready yet." |
| **Closed** (`store.isOpen=false`, `STORE_CLOSED`) | storefront, cart, checkout | Warning dot "Closed · opens 11:00 am" (`nextOpenAt` in the business zone); browsing and cart work; cart bar and Place say "Closed · opens 11:00 am"; with no `nextOpenAt`, "Closed for now". A server `STORE_CLOSED` at place shows the same state and keeps the cart. |
| **Sold out** | menu, cart | Row dimmed with "Sold out", not addable. A cart line that sold out since it was added is flagged on the line ("Sold out, remove to continue") from the quote's `ORDER_ITEM_INVALID item_unavailable`; Place is disabled until removed. |
| **Price changed / option gone** | cart, checkout | Line flagged "Price changed to ₹200" or "An option is no longer available"; the customer confirms (Update) before placing (ONL-FR-04, -15). |
| **Outside the delivery zone** (`DELIVERY_OUT_OF_ZONE`) | checkout | Inline under the address: "We don't deliver to this location yet." with "Switch to takeaway" when takeaway is accepted. Place disabled. |
| Pin missing (`DELIVERY_LOCATION_REQUIRED`) | checkout | "Add a pin so we can check delivery" with "Use my location". |
| **Minimum order** (`BELOW_MINIMUM_ORDER`, `DELIVERY_BELOW_MINIMUM`) | cart, checkout | "Add ₹65 more to order" (from `details.shortBy` / the zone minimum); Place disabled. |
| Order type off (`ORDER_TYPE_NOT_ACCEPTED`) | checkout | The segment is hidden up front; a server refusal shows the reason and switches type. |
| Quote loading / failed / 429 | cart, checkout | "Total unavailable", Place disabled; 429 retries after the server delay. |
| Coupon not applicable | checkout | Server reason in red under the field; the order is priced without it; "Remove coupon" keeps going. |
| **Payment failure** | checkout | Razorpay dismissed / card declined: inline `Alert` above the payment options, "Payment didn't go through. Nothing was charged." with Try again on the **same order**, or "Pay on pickup instead" when cash is accepted. |
| Confirming / delayed | checkout, tracker | "Confirming your payment…"; after the retry ladder, "Still confirming. If money left your account, you don't need to pay again." No Pay control. |
| `PAYMENT_NOT_APPLIED` / `PAYMENTS_UNAVAILABLE` | checkout, tracker | "Please contact the restaurant" with the order number; Pay replaced; never auto-retried. |
| `PHONE_VERIFICATION_REQUIRED` | checkout | "Online ordering is unavailable, contact the restaurant." Cart kept. No OTP form. |
| **Offline** | all | Top banner "You're offline. Your cart is saved." Place / Pay disabled; the tracker shows "Offline, will update when you're back"; a pending gateway attempt resumes on reconnect. |
| Empty cart | cart, checkout | The cart bar is hidden; checkout with an empty cart redirects to the menu. |
| QR table invalid (`TABLE_QR_INVALID`, unknown table) | QR menu | "This table's QR code has changed. Ask the staff for the current one." Shown on load, not after the cart. |
| Waiting for the restaurant | tracker | `pending_approval`: "Waiting for the restaurant to accept your order", calm, with the prep estimate. |
| Awaiting confirmation | tracker | Self-report open: "Waiting for the restaurant to confirm your payment"; no second report, no cancel. |
| Partial / refunds | tracker, account | "₹300 of ₹480 paid · ₹180 due"; Partially refunded; Refunded; cancelled while paid → "Contact the restaurant about your refund". |
| Cancelled | tracker | By customer: "You cancelled this order." By the restaurant: "The restaurant couldn't take this order." Polling stops; "Order again". |
| Expired unpaid | tracker, checkout recovery | "This order expired because it wasn't paid" with "Order again" (re-adds the lines); polling stops; no Pay. Before it expires, an unpaid gateway order shows "Pay within 30 minutes" from `expiresAt`. |
| Feedback | tracker | Submitted → "Thanks for your feedback"; `FEEDBACK_ALREADY_SUBMITTED` → same; a failure keeps the input with Retry. |
| Pending deletion | account, storefront header | Banner with the deletion date and Cancel deletion. |

---

## 5. Components

### Reuse as is (`packages/ui`)

`Button`, `IconButton`, `Icon` (Solar registry), `Sheet`, `Dialog`, `AlertDialog`, `Field`, `Input`, `Textarea`, `Checkbox`, `RadioGroup`, `SegmentedControl`, `CategoryChip`, `QuantityStepper`, `Badge`, `Alert`, `Skeleton`, `EmptyState`, `ErrorState`, `Spinner`, `QrCode` (UPI), `PageTabs`, `Toast` (success only, never errors), `ConnectionIndicator`.

### Add to `packages/ui` (story, unit test, axe test each)

- `MenuItemRow` — the row in §3.1: veg mark, name, price (+ struck MRP), description clamp, rating, photo with the overlapping ADD / stepper, sold-out state. Pure presentational; the app passes callbacks.
- `VegMark` — the FSSAI square-with-dot (veg green / non-veg brown-red, dark pairs); promote the catalog's local one.
- `CartBar` — the fixed bottom bar (count, amount slot, label, disabled reason).
- `StatusStepper` — vertical stepper (done / current / upcoming / failed), with an action slot on the current step and a polite live region.

### Add to `packages/client-core`

- `storefront/cart.ts` — one cart model shared by online and QR, with two persistence adapters: `localStorage` per slug (survives the Google round trip) and `sessionStorage` per slug + table. Lines hold only order-item-contract fields (`menuItemId`, `basePrice`, option objects `{id,name,price}`, `removals`, `preparation`, `specialInstructions`, `quantity`). No PII ever stored.
- `storefront/quote.ts` — request builder from the cart, line-error mapping (`details.lineIndex` → line flags), blocker mapping.
- `storefront/attempt.ts` — checkout attempt (idempotency key, order id, tracking token, gateway ref) per slug, non-PII, cleared on customer sign-out and on a terminal order.
- `storefront/tracker.ts` — status/payment presentation from the tracking response, polling policy (10 s, paused hidden, stop at terminal, 3 s for 2 min after a gateway return).
- `storefront/api.ts` — typed calls on the **customer** client.
- Storage keys registered with scope `device` + slug for §11 cleanup.

### Add to `packages/domain`

`SELF_REPORT_PAYMENT_METHODS` (`upi`, `net_banking`; done in the API PR), the new error codes (done), store-flow helpers if the web needs a shared status label map.

---

## 6. Accessibility

- Every control ≥ 44 × 44 px (ADD pill, steppers, chips through padding, radio rows 52 px).
- Item sheet and sign-in gate trap and restore focus; Escape closes the sheet (not the sign-in gate).
- Category rail is a list of links with `aria-current` on the active section.
- Price changes from the quote are announced in a polite live region on the bill ("Total ₹520"); tracker status changes too.
- Colour is never the only signal: closed / open have words, sold out has a label, the veg mark has `aria-label`.
- Delivery pin has a keyboard alternative (Use my location, then nudge with arrow keys once the map lands).
- Contrast AA in both themes; the accent is checked for AA on `primary-foreground` in all three palettes.

---

## 7. API gaps (BE-OO-xx)

Compared PRD 06 with what `apps/api` serves on `dev` (customer-order, customer-auth, qr, coupon, delivery, payment, public menu, tracking). Priority: P0 blocks a launch goal, P1 needed for a PRD requirement, P2 polish or follow-up.

| ID | Gap | PRD | Pri | Status |
|---|---|---|---|---|
| BE-OO-01 | No public quote. Added `POST /order-online/:slug/quote` (lines, pricing, coupon, delivery zone, store, blockers, `canPlace`) and `POST /public/order/:slug/quote`. Quote and place share one resolver (`customer-cart-pricing.ts`) and one pricing pass, so quote total = charged total. | ONL-FR-11..15, G2, BE-02 | P0 | **fixed (WIP)** |
| BE-OO-02 | Store hours ignored. Config now has `store {isOpen, nextOpenAt, closesAt, hoursConfigured}` and `business.timezone`, computed server-side in the outlet zone; checkout refuses `STORE_CLOSED`. Unconfigured hours = open. | ONL-FR-09, BE-24, Q2 | P0 | **fixed (WIP)** |
| BE-OO-03 | Rejections had no codes. Added `ONLINE_ORDERING_DISABLED`, `SELF_ORDER_DISABLED`, `ORDER_TYPE_NOT_ACCEPTED`, `PAYMENT_METHOD_NOT_ACCEPTED`, `BELOW_MINIMUM_ORDER`; item-level refusals are `ORDER_ITEM_INVALID` with `lineIndex` and a reason. | ONL-FR-15, -29 | P1 | **fixed (WIP)** |
| BE-OO-04 | Tracking response too thin. Added `currency`, `balanceDue`, `orderType`, `paymentMethod`, `business {name, slug, logo}`, `canCancel`, `canPayOnline`, `canSelfReport`, `feedbackSubmitted`, `cancelledBy`, `isTerminal`, `expired`, `deliveryTrackingToken` (BE-45). Table number only for dine-in. | ONL-FR-47..50 | P1 | **fixed (WIP)** |
| BE-OO-05 | No customer cancel. `POST /public/order/track/:token/cancel`: only `pending_approval`, unpaid, no pending self-report, no refund in flight; same side effects as a staff cancel, audited as the customer; 409 `ORDER_NOT_CANCELLABLE`. | ONL-FR-67, Q3, CUS-13c | P1 | **fixed (WIP)** |
| BE-OO-06 | Unpaid online orders were never expired. A sweep (`OnlineOrderExpiryService`, every 5 min under a cron lock) cancels **gateway-prepaid** (Razorpay, Stripe, Dodo) online orders still `pending_approval` and unpaid after **30 minutes untouched**. Starting a payment touches the order (fresh 30 minutes); an open gateway attempt, a pending self-report, an accept or any payment keeps it; all re-checked under the order lock, so it is idempotent. Same cancel as staff (coupon and delivery released by the listeners; stock is only deducted on completion). Cash and pay-at-counter orders and QR orders never expire. Tracker: `expired`, `expiresAt`, `cancelledBy: system`. | ONL-FR-68, Q3 | P1 | **fixed** (decided 2026-10-07) |
| BE-OO-07 | Self-report accepted `card`, `wallet`. Now UPI and bank transfer only (`bank_transfer` → `net_banking`), from `@ocopus/domain`. | ONL-FR-44, Q5 | P1 | **fixed (WIP)** |
| BE-OO-08 | `payment-qr` took the client's amount. With `trackingToken` the amount is the order's `balanceDue` and the order must belong to the slug. | ONL-FR-43, CUS-29 | P1 | **fixed (WIP)** |
| BE-OO-09 | Dodo `returnUrl` wasn't checked (open redirect). Now must be a configured frontend origin (`INVALID_RETURN_URL`). | ONL-FR-38, CUS-29 | P1 | **fixed (WIP)** |
| BE-OO-10 | Public QR routes ignored the `qr-ordering` feature. Info, menu, quote and place now need the toggle and the feature (`SELF_ORDER_DISABLED`). | ONL-FR-41, CUS-34 | P1 | **fixed (WIP)** |
| BE-OO-11 | Feedback body was an inline type (no validation in the contract). `OrderFeedbackDto` (int 1–5, ≤1000); duplicate is 409 `FEEDBACK_ALREADY_SUBMITTED`; the write is tenant-scoped. | ONL-FR-51, CUS-28 | P1 | **fixed (WIP)** |
| BE-OO-12 | QR menu spread raw catalog rows. Now the same public item shape as the online menu. | security | P1 | **fixed (WIP)** |
| BE-OO-13 | `/me/orders` had no tracking token, type, currency or balance. Added; the token only for **open orders this account placed** (`customerInfo.endCustomerId`, written at checkout), because the per-restaurant Customer can be shared through an unverified phone (tenant + PII audit). | ONL-FR-54, -69, BE-DR-06 | P1 | **fixed** |
| BE-OO-14 | Profile had no `deletionRequestedAt`. Added. | ONL-FR-62, BE-12 | P1 | **fixed (WIP)** |
| BE-OO-15 | Reorder dropped modifiers. Lines now keep options, re-resolved at today's prices; a line whose options no longer resolve comes back plain with `optionsChanged`. | ONL-FR-55 | P1 | **fixed (WIP)** |
| BE-OO-16 | No brand in public config: the business palette isn't exposed to the storefront or QR info. Add `business.palette`. | §3.4 | P1 | **fixed** |
| BE-OO-17 | Sold-out items are filtered out of public menus, so they can't be shown as sold out. Return them with `isAvailable:false` (place still refuses them). | ONL-FR-05, §4 | P2 | **fixed** |
| BE-OO-18 | No way to check a QR table before ordering. `GET /public/order/:slug?table=&t=` returns `table {tableNumber, status: ok / invalid}` (missing and stale are one value, so table numbers can't be probed). | §2.2 | P1 | **fixed** |
| BE-OO-19 | Marketing consent (per business and channel, email only) has no model. Needs BE-20 (PRD 10). | ONL-FR-30 | P2 | deferred (no checkbox until it exists) |
| BE-OO-20 | Per-phone spam cooldown is in memory, per instance. Move to Redis. | ONL-FR-29 | P2 | deferred |
| BE-OO-21 | Online and QR orders carry no service charge (POS does). | ONL-FR-12 | — | **decided 2026-10-07: none** (D5) |
| BE-OO-22 | Address pincode accepts any digits/spaces/dashes. India launch wants 6 digits; the client validates, the server stays tolerant of saved addresses. | ONL-FR-53, -65 | P2 | deferred |
| BE-OO-23 | Phone OTP sign-in, binding and the verification gate. | ONL-FR-18, -19, -21, BE-23 | — | deferred by decision (SMS) |
| BE-OO-24 | Signed-in shopper's per-customer coupon limit for guests is only known at place (phone). The quote reports what it can; place is authoritative. | ONL-FR-32 | P2 | accepted |
| BE-OO-25 | A QR order could be placed from anywhere the QR photo travelled. Setting `qrRequireSeated` (default **on**): QR place needs the table seated (occupied through the tables flow, or an open order staff took on it; a QR order still waiting for approval doesn't count) until the bill closes or the table is freed, else 409 `TABLE_NOT_SEATED`. `GET /public/order/:slug?table=&t=` now returns `table {tableNumber, status, seated, pinRequired, paused}`; the extra flags are only ever true for a valid QR, so an invalid one still reveals nothing. Menu and quote stay browsable. A cancelled QR order (reject, spam reject, expiry, customer cancel) never frees the table: the host seated it and the party is still there. **Rollout:** the gate is on by default, so a business whose staff don't seat tables in the app starts getting `TABLE_NOT_SEATED` on deploy; turn it off per business or seat tables. **2026-10-11, default changed to off** on the user's report ("the app says ask the staff… and the user is just stuck"): guests sit down and scan before staff touch the system, and every QR order already waits in `pending_approval`. With the gate off, an order from an unseated table is placed with the `tableNotSeated` risk flag (BE-OO-28; "Table wasn't seated yet" on the approval card), accepting it seats the table (`occupied`, a session naming the order, in the accept transaction; an existing session without an order gets it attached; a session the accept started is marked `qrSeated`, so cancelling that order frees the table, while a QR cancel on a host-seated table still leaves it seated), and the public table check reports `seated: true` ("can order without being seated"). Owners can still turn the gate on in Settings › Payments; with it on, the guest page keeps the cart and offers "Try again", which re-reads the table. Saves no longer persist defaults into `settings.ordering`, so a default change reaches every business that never chose. Caps, blocklist and auto-pause, table PIN and prepay are unchanged; note the PIN only exists once a table has a session, so with the gate off an unseated table's first order isn't PIN-checked (it is flagged and still needs a manager's accept). | QR anti-abuse | P1 | **fixed** |
| BE-OO-26 | No proof the diner is at the table. Setting `qrTablePin` (default off): a 4-digit PIN per table session (every new session gets one; older sessions get one on first need), kept in `currentSession.qrPin`, **never on a public route**. Staff read it on the table rows the drawer uses (`currentSession.qrPin`), `GET …/tables/:id/qr-pin` (STAFF+, `{pin, required}`) and the KOT payload (`kot.tableQrPin`; the KOT and seat slip are printed client-side). Place takes `tablePin`, once per device per session (verified device hashes on the session): 400 `TABLE_PIN_REQUIRED`, 400 `TABLE_PIN_INVALID` (`details.attemptsLeft`), 429 `TABLE_PIN_LOCKED` after 5 wrong tries per device per table in 10 minutes, or 15 per table session from all devices together (the device id is the client's, so the per-device count alone can be reset). The PIN is never logged; MCP / assistant table output and the session-end audit row drop it, and no read returns the verified-device hashes. | QR anti-abuse | P1 | **fixed** |
| BE-OO-27 | No QR limits beyond the per-IP throttle. At most 2 `pending_approval` QR orders per table (409 `TABLE_PENDING_LIMIT`); hourly caps per device (6) and per phone (6) per business in Redis (429 `QR_DEVICE_LIMIT`, `QR_PHONE_LIMIT`), counted on placed orders, failing open when Redis is down; `QR_PLACE_HOURLY_LIMIT` raises them outside production like the IP limit. Device id: the API sets a first-party `qr_did` cookie (httpOnly, SameSite=Lax, 1 year) on the public QR routes when absent and also reads `x-device-id` (the web app's localStorage uuid), cookie first. Only an HMAC of it is stored (`orders.qr_device_hash`). | QR anti-abuse, ONL-FR-29 | P1 | **fixed** |
| BE-OO-28 | Staff had nothing to judge a QR order by. `riskFlags: string[]` on the order (staff order detail, list, active orders and the socket payload): `firstOrderOnTable`, `newDevice`, `farFromStore` (only when the diner volunteered `location {lat,lng}` on place and the business has coordinates; over 1 km; the location is not stored), `repeatRejectedDevice` (a rejected order from this device here in the last 7 days), `tableNotSeated` (2026-10-11: nobody had seated the table, only possible with BE-OO-25's gate off). Hints only, never a refusal. `offStoreNetwork` skipped: there is no business IP setting. | QR anti-abuse | P1 | **fixed** |
| BE-OO-29 | Staff couldn't stop a prankster. Reject takes `reason: "spam"`: the order's device hash and phone (HMAC, never plaintext) are blocked from QR ordering at this business for 30 days (`qr_blocks`, purged after expiry by the daily retention sweep; QR orders only), and the third spam reject on one table within an hour pauses QR ordering there (`tables.qr_paused_at`, `tableQrPaused: true` on the reject response). `POST …/tables/:id/qr/resume` (MANAGER+, audited) resumes. A blocked device or phone gets 403 `QR_ORDERING_BLOCKED`, a paused table 409 `TABLE_QR_PAUSED`, both with the generic "Ordering is unavailable, please ask staff". | QR anti-abuse | P1 | **fixed** |
| BE-OO-30 | **removed 2026-10-11, see `qr-ordering-simple-brief.md`** (BE-QR-01/02: table QR is paid at the end and nothing gates accept on payment; the setting, `PREPAYMENT_PENDING` and the sweep's QR branch are gone). Original: Big QR orders were cooked unpaid. Setting `qrPrepayAbove` (number or null; default null = off; 0 = every QR order): a QR order whose total exceeds it is placed with `prepayRequired: true` and can't be accepted until `paymentStatus` is `paid` (a staff-confirmed UPI self-report or a gateway payment): 409 `PREPAYMENT_PENDING`. `prepayRequired` is on the place response, the tracker and staff order payloads; `business.ordering.qrPrepayAbove` on the QR info. The unpaid sweep (BE-OO-06) also expires these after 30 minutes untouched (`expiresAt` on the tracker). A 0.00 order is never prepay-required. The flag is fixed at place time (a later staff edit or setting change doesn't re-evaluate it). | QR anti-abuse | P1 | **fixed** |
| BE-OO-31 | The tracker had no map data or courier. Added `deliveryArea` (the drop pin rounded to 3 dp), `deliveryStatus`, `deliveryEstimatedMinutes` and `courier {name, phone}` once a rider is assigned. The tracker's `business` also carries `palette` for the accent. | U01 tracking | P1 | **fixed** |

Audit follow-ups also in the API PR: the quote throttle is 6/2 s and 60/min (it checks coupon codes, so it can't be a faster oracle than `coupon/preview`); a tracker cancel refuses a suspended business like the other public paths.

Unit tests: `online-order-quote.spec.ts` (quote = checkout pricing for six fixture carts incl. coupon, mixed tax and delivery; blockers; line errors; closed checkout writes nothing; QR quote = place; CUS-34), `order-customer-cancel.spec.ts` (Q3 rules under the lock), `store-hours.util.spec.ts`, `online-order-expiry.spec.ts` (BE-OO-06 sweep), PII regression tests on the tracker view and the account history, and updated self-report / storefront specs. QR anti-abuse (§7.1): `qr-anti-abuse.spec.ts`, `qr-device-cookie.spec.ts`, `order-qr-antiabuse.spec.ts`, `table-qr.spec.ts`, `lib/qr-abuse/qr-abuse.spec.ts`; migration `20261009100000_qr_anti_abuse` (authored and applied locally, not to staging or prod).

### 7.1 QR anti-abuse (BE-OO-25..30)

**Threat model** (user-approved 2026-10-07): a photographed or shared table QR is not a secret, and a location can be faked. So the API gates on a seated table, adds limits, and gives staff hints. It never blocks on location.

The six measures:

1. **Seated table** (`qrRequireSeated`, default **off** since 2026-10-11): with it on, no order from a table nobody seated (BE-OO-25); with it off, such an order carries `tableNotSeated` and accepting it seats the table.
2. **Table PIN** (`qrTablePin`, default off): a 4-digit PIN per table session, once per device, from staff (BE-OO-26).
3. **Limits**: 2 waiting QR orders per table; hourly caps per device and per phone; on top of the IP throttle (BE-OO-27).
4. **Risk flags** on the approval card: first order on the table, new device, far from the store, repeat rejected device (BE-OO-28).
5. **Reject as spam**: blocks the device and phone for 30 days; three in an hour on one table pauses its QR until staff resume (BE-OO-29).
6. ~~**Prepay above a total** (`qrPrepayAbove`, default off): paid before staff can accept (BE-OO-30).~~ Removed 2026-10-11, see `qr-ordering-simple-brief.md`. Staff Accept is the gate; the guest pays at the end.

New states the customer sees (QR page, from the info `table` flags on load and the place error codes):

| State | When | Copy |
|---|---|---|
| Not seated | `table.seated === false` on load, or place 409 `TABLE_NOT_SEATED` | "Ask a staff member to seat you." Menu stays browsable; Place disabled. |
| PIN entry | `table.pinRequired`, or place 400 `TABLE_PIN_REQUIRED` | A 4-digit PIN field before Place ("Ask a staff member for the table PIN"); sent as `tablePin`. Wrong: 400 `TABLE_PIN_INVALID`, show `details.attemptsLeft`. |
| PIN locked | place 429 `TABLE_PIN_LOCKED` | "Too many tries. Ask a staff member." No field until the page is reloaded later. |
| Blocked | place 403 `QR_ORDERING_BLOCKED` | "Ordering is unavailable, please ask staff." Nothing else (never says why). |
| Paused table | `table.paused` on load, or place 409 `TABLE_QR_PAUSED` | Same generic "Ordering is unavailable, please ask staff." |
| Busy table / caps | 409 `TABLE_PENDING_LIMIT`, 429 `QR_DEVICE_LIMIT` / `QR_PHONE_LIMIT` | "This table already has orders waiting" / "Too many orders, please ask staff." |
| ~~Prepay required~~ | Removed 2026-10-11, see `qr-ordering-simple-brief.md` | The tracker shows "Sent to the restaurant", then a pay section from Accepted (UPI, online, counter). |

The web app sends `x-device-id` (a localStorage uuid) on the public QR calls and may send `location {lat,lng}` on place only after the diner allows it (never asked up front). The API's `qr_did` cookie works without either.

**Staff settings.** There is no QR self-ordering settings page in `apps/web` yet; PRD 16 SET-FR-15 (QR self-ordering section) must add the three settings on `PUT …/ordering/settings`: `qrRequireSeated` (switch, default off since 2026-10-11), `qrTablePin` (switch, default off), `qrPrepayAbove` (money input, empty = off, 0 = always). The Orders approval card shows `riskFlags`, `prepayRequired` (accept disabled until paid) and a "Reject as spam" action (`reason: "spam"`); the table drawer shows `currentSession.qrPin` (or `GET …/tables/:id/qr-pin`) and, when `qrPausedAt` is set, a "Resume QR ordering" action for managers.

**Known limits.** The device id and the phone are both the client's to choose, so the device and phone caps are speed bumps, not walls; the per-IP throttle, the seated gate and the staff accept remain the real controls. The 2-pending limit is checked before the insert, so two simultaneous places can make it 3. Rotating `FIELD_ENCRYPTION_KEY` changes the abuse HMAC and resets every block and device history. The `qr_did` cookie and the device / phone hashes should be listed in `docs/DATA-COMPLIANCE-AUDIT.md` as anti-fraud data (follow-up).

**Still open.** Phone OTP (BE-OO-23) stays deferred by decision; it is the next lever for delivery and cash-on-delivery abuse, which none of the QR measures cover.

---

## 8. Web build notes

- Every displayed total is the server quote. The only client arithmetic is the display-only "Add · ₹420" on the item sheet and the "₹480 + taxes" placeholder on the cart bar before the first quote; neither is ever sent.
- Quote debounce 300 ms, stale responses discarded by a request counter, re-quoted on cart, type, pin and coupon changes.
- Place: mint the key on press for the payload; reuse on every retry; a definitive 4xx ends the attempt; a changed payload is a new attempt.
- Razorpay handler response persisted (non-PII, by order id) before verify; verify retry ladder `[0,1,2,4,8,15] s` via the client-core gateway state machine.
- The tracker polls with `cache: 'no-store'`, 10 s, paused while hidden, stopped at terminal.
- On customer sign-out, clear the attempts, the in-memory profile and the customer query caches. Carts carry no PII and stay.
- QR place throttle: the API honours `QR_PLACE_HOURLY_LIMIT` outside production, which the e2e runs rely on.

---

## 9. Decisions (defaults taken)

| # | Decision | Default |
|---|---|---|
| D1 | One cart module for online and QR | Shared model; online `localStorage` per slug, QR `sessionStorage` per slug + table (lost when the tab closes; said in the cart help). |
| D2 | Closed store | Browse and build a cart; Place disabled with the next opening time; unconfigured hours read as open. |
| D3 | Hours on QR | QR dine-in is **not** hours-gated (the diner is in the restaurant and staff accept each order). Only online is. |
| D4 | Sold-out items | Shown dimmed with "Sold out" at the end of their section, not addable (BE-OO-17). |
| D5 | Service charge on online/QR | None (decided by the user 2026-10-07), matching the server; no service-charge line is shown. |
| D6 | Guest vs sign-in | Guest by default when `authEnabled=false`; Google offered after the order ("track orders and earn points"); with `authEnabled=true`, a gate at checkout only. |
| D7 | Marketing consent | No checkbox until BE-20 can store it (never a checkbox that does nothing). |
| D8 | Self-report methods | UPI and bank transfer. |
| D9 | QR payment | Place first, always, then straight to the tracker. **Updated 2026-10-11 (`qr-ordering-simple-brief.md`):** table QR is paid at the end; from Accepted the tracker offers "Pay by UPI" (when UPI is set up), "Pay online" (when the platform checkout is), and the counter. No prepay and no "I've paid" self-report on table QR. |
| D10 | Accent and identity | U01: monochrome with the business palette as the one accent (cart pill, progress, active); the wordmark or logo leads; "Powered by" small in the footer. |
| D11 | Item presentation | U01: "Recommended for you" as two-up photo cards on soft plates; the full menu keeps rows with a right-hand photo and the overlapping ADD so a long menu stays scannable. |
| D12 | Item detail | U01: full-height sheet with a grab handle, hero on a soft surface, tag chips, groups divided by hairlines, sticky stepper + dark "Add to cart ₹price" pill; a centred sheet from 768 px. |
| D13 | Layout by width | U01 at 375/430; 768 = the same header with a 720 px column; 1280 = the same header with a sticky cart rail instead of the floating pill. |
| D14 | Delivery location | A draggable map pin at launch (decided 2026-10-07): **Leaflet**, loaded lazily on the address step only, tiles from `PUBLIC_MAP_TILE_URL` / `PUBLIC_MAP_TILE_ATTRIBUTION` (OpenStreetMap in dev, attribution shown, OSM credited on `/credits`), plus "Use my location" (asked only on tap) and arrow-key nudging. Delivery can't continue without a pin when zones exist. |
| D15 | Payment option order | Pay online (Razorpay: UPI, cards, netbanking) first when enabled, then Card (Stripe), Dodo, then Pay on pickup / delivery. |
| D16 | Tracker polling | 10 s uncached; 3 s for 2 min after a gateway return; stop at terminal; pause hidden. |
| D17 | Route group | New `(store)` group with its own layout; never reads the staff session. |
| D18 | Cancel control | Quiet destructive text link + confirm dialog, only when the server says `canCancel`. Unpaid gateway orders show "Pay within 30 minutes" from `expiresAt`. |
| D19 | Account layout | One page with divided sections, Orders with This restaurant / All tabs; no nested cards. |
| D20 | Sign-out | Clears attempts, profile and customer caches; carts (no PII) stay. |
| D21 | "Help me choose" quiz (U01 Question 1/8) | Deferred: noted, not built. Quick actions ship Repeat last order and Surprise me. |
| D22 | Tracker map | Delivery orders only, centred on the drop **area** (rounded to ~110 m, BE-OO-31), never the exact pin; no live rider location (there is none). |

---

## 10. Answered by the user (2026-10-07)

1. **Map pin:** Leaflet with configurable tiles, draggable pin at launch, lazily loaded, OSM credited (D14).
2. **Service charge:** none on online or QR orders (D5, BE-OO-21).
3. **Auto-expiry:** 30 minutes, gateway-prepaid unpaid orders only; cash and pay-at-counter never expire (BE-OO-06, in the API PR).
