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
| `/order/:slug/:table/checkout` | QR details + place + prepay | `POST …/place` (+ key), `…/payment-qr` (by tracking token), Dodo |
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
     → Place (key) → [requirePrepayment or diner chooses "Pay now"]
         UPI QR for the placed balance → "I've paid" (UPI / bank transfer + ref) → Tracker "Awaiting confirmation"
     → "Pay at the counter" → Tracker (unpaid)
```

The table token is checked when the page loads (BE-OO-18), so a rotated or stale QR says so before the diner builds a cart.

### 2.3 Tracker

Status sentence H1, then a vertical stepper (Waiting for the restaurant → Accepted → Preparing → Ready → Served / Out for delivery → Completed), then payment, then the order. Inline actions on the payment step: **Pay now** (Dodo, only when it can work), **I've already paid** (self-report). **Cancel order** is a quiet destructive text link while it's still allowed. Feedback (1–5 + comment) appears at ready / served / completed, once.

### 2.4 Sign-in and account

Google only at launch (SMS deferred). Guest checkout is the default when `authEnabled=false`; after a guest order the success screen offers "Sign in with Google to track orders and earn points" — never before browsing. With `authEnabled=true` the checkout opens a non-dismissible sign-in gate (only "Back to menu") after the session resolves. A customer 401 reopens the gate in place and retries with the same attempt key; it never goes to the staff `/login`.

---

## 3. Layout

### 3.1 375–430 px (the design target)

**Storefront header** (not sticky): 56 px logo (rounded square, `bg-muted` fallback with initials), restaurant name 24/30 semibold, one meta line in 14 px muted: `Open · closes 11:00 pm` (success dot) or `Closed · opens 11:00 am` (warning dot), then `· ~25 min` prep time. Below it, the order-type segmented control (Takeaway | Delivery), hidden when only one type is accepted (then a plain label). On QR the segmented control is replaced by a "Table 12" chip and "Dine in".

**Sticky rail** (48 px, `bg-background/95` with a bottom hairline): horizontally scrolling category chips (`CategoryChip`, 36 px tall, ≥44 px hit area through padding), active chip = primary text with a 2 px underline. A search icon button at the start and a "Veg" switch at the end. Scrolling the menu moves the active chip; tapping a chip scrolls to the section with the rail offset.

**Menu section**: section title 18/24 semibold with item count, no box. Item rows separated by hairlines:

```
 ┌───────────────────────────────────────────────┐
 │ ● Paneer tikka roll              ┌─────────┐ │  ● veg/non-veg mark (12 px)
 │ ₹180   ̶₹̶2̶0̶0̶                       │  photo  │ │  name 16/22 medium, 2 lines max
 │ Charred paneer, mint chutney,    │  96×96  │ │  price 15 tabular; description
 │ onions in a flaky paratha…       └──┬───┬──┘ │  13/18 muted, 2 lines
 │ ★ 4.5 (32)                        [  ADD +  ]  │  ADD 88×36 pill overlapping the
 │                                   Customisable │  photo bottom by half; hit ≥44
 └───────────────────────────────────────────────┘
```

Without a photo, ADD sits right-aligned, vertically centred. In the cart, ADD becomes a `QuantityStepper` (− n +), 36 px tall, 44 px hit targets. Sold out: row at 50 % opacity, "Sold out" label in place of ADD, sorted to the end of its section.

**Cart bar** (only when the cart has items): fixed bottom, 12 px inset, 56 px tall, radius 14, `bg-primary text-primary-foreground`: "2 items · ₹480" left (the quote total, or the item sum labelled "+ taxes" until the quote lands), "View cart" + chevron right. Respects `env(safe-area-inset-bottom)`. Closed store: the bar reads "Closed · opens 11:00 am" and goes to the cart, where Checkout is disabled.

**Item sheet** (`Sheet` from the bottom, up to 92 dvh, focus trapped): optional 4:3 photo, name, veg mark, price, description, ratings link (reviews, P2). Groups: title 16 semibold, chip "Required · pick 1" / "Optional · up to 3" (`Badge`, success when satisfied), options as 52 px rows (`RadioGroup` for pick-one, `Checkbox` for many) with "+₹40" right-aligned muted. Removals and a note (`Textarea`, 200 chars). Sticky footer: `QuantityStepper` left, primary button right "Add · ₹420". If a required group is empty, the button scrolls to it and marks it instead of being disabled.

**Cart sheet** (from the cart bar): restaurant name as title, lines with options under the name ("Large · Cheese"), stepper, line total; bill rows from the quote; the primary button "Checkout" (online) / "Continue" (QR).

**Checkout** (one column, sections separated by 8 px `bg-muted` bands, no cards):
1. Your order (collapsed summary "3 items · Edit").
2. Contact: name, phone (+91, normalised to E.164), email optional. Signed-in customers see their name/email prefilled.
3. Delivery address (delivery only): saved addresses as radio rows; "Add address" opens the address form; the pin row says "Pinned" or "Add a pin to deliver here".
4. Offers: one row "Apply coupon" → inline input + Apply; applied shows "SAVE50 · ₹50 saved" with Remove; not applicable shows the server reason in `text-destructive`.
5. Bill details: Item total, Discount (success), Delivery fee (or "Free" when waived), GST, then **To pay** bold. Values only from the quote. Loading/failed: "Total unavailable".
6. Payment: radio cards (the one place cards are right): "Pay online (UPI, cards)" (Razorpay), "Card" (Stripe), "Pay with Dodo", "Pay on pickup / delivery" (cash). Test mode labelled.
7. Sticky footer 64 px: "₹520 · To pay" left, primary "Place order" / "Pay ₹520" right. Any blocker shows as a one-line `Alert` directly above the footer and the button says why ("Closed · opens 11:00 am", "Add ₹65 more", "Outside delivery area").

**Tracker**: restaurant logo + name row (small), H1 status sentence 22/28, sub-line "Order #23 · Table 12" or "Takeaway", then the stepper (vertical, 2 px line, current node primary), payment block, items (collapsible), bill, help ("Call the restaurant" when a phone is known), feedback.

**Account**: page title "Your account", then sections with hairline dividers: Profile, Addresses, Orders (This restaurant / All tabs, rows expand to lines + Reorder + Rate + Track), Points, Signed-in devices, Privacy (Download my data, Delete account), Sign out.

### 3.2 768 px

Centred column, max 720 px. Menu rows in **two columns** (still rows with hairlines, not boxes). Item sheet becomes a centred `Dialog` (max 560 px). Cart bar stays. Checkout stays one column at 640 px.

### 3.3 1280 px

Three zones: left sticky category list (220 px, 2 px active bar), centre menu (two-column rows), right **persistent cart rail** (360 px, sticky, hairline left border) with lines, steppers, bill and Checkout. The floating cart bar disappears. Checkout becomes form (max 640) + sticky bill/CTA rail (360). Tracker: status and stepper left, order details right.

### 3.4 Brand

- **Accent** = the business palette (`settings.palette`: ledger / graphite / stone) applied through `data-palette` on `<html>` by the store layout, so `primary` is the restaurant's colour. Used for the primary CTA, cart bar, active chip, links and the current tracker node. Never for backgrounds or section tints. Needs BE-OO-16.
- **Identity**: the logo and name lead every screen (storefront header, cart title, checkout summary, tracker). Our name appears once, "Powered by …" 12 px muted in the footer.
- **Imagery**: item photos at 1:1, `object-cover`, radius 12; categories without photos get text chips (no stock icons).
- **Type**: Inter (the app font) with a heavier display weight for the name and section titles; tabular numbers for prices.
- **Dark mode**: tokens only; photos get no filter; the veg mark keeps its green/red (with `dark:` pairs) because it's a regulatory mark.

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

Audit follow-ups also in the API PR: the quote throttle is 6/2 s and 60/min (it checks coupon codes, so it can't be a faster oracle than `coupon/preview`); a tracker cancel refuses a suspended business like the other public paths.

Unit tests: `online-order-quote.spec.ts` (quote = checkout pricing for six fixture carts incl. coupon, mixed tax and delivery; blockers; line errors; closed checkout writes nothing; QR quote = place; CUS-34), `order-customer-cancel.spec.ts` (Q3 rules under the lock), `store-hours.util.spec.ts`, `online-order-expiry.spec.ts` (BE-OO-06 sweep), PII regression tests on the tracker view and the account history, and updated self-report / storefront specs. No migrations are needed.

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
| D9 | QR payment | Place first, always. Then "Pay now (UPI)" when UPI is configured, "Pay at the counter" otherwise or by choice; prepay required only when `requirePrepayment`. |
| D10 | Accent and identity | The business palette as `primary`; logo + name lead; no cover photo (there's no field for one); "Powered by" small in the footer. |
| D11 | Item presentation | Rows with a right-hand 96 px photo and the overlapping ADD (District/Zomato), not a card grid; hairlines between rows. |
| D12 | Modifier UI | Bottom sheet below 768 px, dialog above; required-group chip; CTA shows the display-only price. |
| D13 | Desktop | Three zones with a persistent cart rail at 1280; centred column with two-column rows at 768. |
| D14 | Delivery location | A draggable map pin at launch (decided 2026-10-07): **Leaflet**, loaded lazily on the address step only, tiles from `PUBLIC_MAP_TILE_URL` / `PUBLIC_MAP_TILE_ATTRIBUTION` (OpenStreetMap in dev, attribution shown, OSM credited on `/credits`), plus "Use my location" (asked only on tap) and arrow-key nudging. Delivery can't continue without a pin when zones exist. |
| D15 | Payment option order | Pay online (Razorpay: UPI, cards, netbanking) first when enabled, then Card (Stripe), Dodo, then Pay on pickup / delivery. |
| D16 | Tracker polling | 10 s uncached; 3 s for 2 min after a gateway return; stop at terminal; pause hidden. |
| D17 | Route group | New `(store)` group with its own layout; never reads the staff session. |
| D18 | Cancel control | Quiet destructive text link + confirm dialog, only when the server says `canCancel`. Unpaid gateway orders show "Pay within 30 minutes" from `expiresAt`. |
| D19 | Account layout | One page with divided sections, Orders with This restaurant / All tabs; no nested cards. |
| D20 | Sign-out | Clears attempts, profile and customer caches; carts (no PII) stay. |

---

## 10. Answered by the user (2026-10-07)

1. **Map pin:** Leaflet with configurable tiles, draggable pin at launch, lazily loaded, OSM credited (D14).
2. **Service charge:** none on online or QR orders (D5, BE-OO-21).
3. **Auto-expiry:** 30 minutes, gateway-prepaid unpaid orders only; cash and pay-at-counter never expire (BE-OO-06, in the API PR).
