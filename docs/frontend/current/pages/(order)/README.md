# (order) pages

QR table self-ordering and the shared customer order tracker. Anonymous: `hooks.server.ts` passes every `/order*` path through without a session or maintenance check. The group layout is a bare wrapper. The group `+error.svelte` shows a generic "couldn't load this page, ask a staff member" message with a reload action, and hides the real status and message.

| Page | Route | One line |
|---|---|---|
| [order/[slug]/[tableNumber]](order/[slug]/[tableNumber]/page.md) | `/order/:slug/:tableNumber` | QR menu for a table: browse, choose modifiers, build a cart (sessionStorage). |
| [order/[slug]/[tableNumber]/checkout](order/[slug]/[tableNumber]/checkout/page.md) | `/order/:slug/:tableNumber/checkout` | Name and phone, an optional prepay step (Dodo redirect or UPI deep link), then place the order. |
| [order/track/[trackingToken]](order/track/[trackingToken]/page.md) | `/order/track/:trackingToken` | Order status, items, payment state (including "Awaiting confirmation"), Pay Now (Dodo) and feedback. Used by both QR and online orders. |
