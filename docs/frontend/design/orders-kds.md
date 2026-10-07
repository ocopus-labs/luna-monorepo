# Orders and kitchen display: as built

- **Status:** built 2026-10-07 on `feat/web-orders`.
  - **Spec:** [orders-kds-brief.md](orders-kds-brief.md).
  - **Evidence:** [orders-kds-research.md](orders-kds-research.md) and the references in [`design-refs/orders/`](../design-refs/orders/).
  - **Behaviour:** [PRD 04](../prd/04-orders-kds.md), including the 2026-10-07 amendments in its §13.
- **Screens:** [`screens/orders/`](screens/orders/) and [`screens/kds/`](screens/kds/), from `apps/web/tests/screens/orders.shots.ts`, against the real local API.
  - Orders at 375 and 1280.
  - The KDS and the hall board also at 1920 × 1080.
  - All in light and dark.
- **Decisions 2026-10-07:** recall = 3 s undo plus a view-only "Recently done"; approval chime plus a 60 s reminder for managers; no "Picked up" column on the hall board; Completed stays its own tab; the KDS is dark by default. These are defaults and can be changed (PRD 04 §13).

## What was built

| Area | Where | Notes |
|---|---|---|
| Orders workspace | `routes/…/orders/(lists)/+layout.svelte` | One header with tabs: Overview · Open · Approval · History · Completed. Tab counts are server figures. Also: the live indicator (live only after the join is acknowledged), jump to an order, and the way to the KDS (`KitchenEntry`). |
| Overview | `orders/(lists)/+page.svelte` | KPI strip from the `orders/summary` aggregate for the business day. Yesterday's delta comes from its own read. Revenue shows for MANAGER+ / ACCOUNTANT only. Below: the live queue (oldest first, one verb per row) and the approval rail. |
| Open | `orders/(lists)/pending/+page.svelte` | The shared DataTable over the full `orders/active` result, with type tabs and counts, search, and a By table grouping (device preference). Below 640 px rows are stacked, not cards. |
| Approval | `orders/(lists)/pending-approval/+page.svelte` | The first row expands to its lines and notes. Accept and Reject are MANAGER+. Reject takes reason chips. `ORDER_ALREADY_DECIDED` reads "Already handled by another manager". Sound control on the page. |
| History / Completed | `lib/orders/OrderHistoryList.svelte` | Server filters and pages, all in the URL. Business-timezone day bounds. Totals from the summary aggregate. Rows expand inline. Export is MANAGER+. Completed has Today / Yesterday / All by completion time. |
| Order page | `orders/[orderId]/+page.svelte` | Kitchen plane: lines with their state, Mark served, legal item actions, cancel with a reason, activity in sentences. Money plane: bill, payments with refunds nested, self-report, e-invoice. Dialogs and sheets for keyed two-step refunds, void, cancel (with refund first when paid), delete, discount (with the manager PIN), transfer / split / merge, and payment (the till's `PaymentPanel`, moved to `lib/payment`). On a phone, a sticky money bar. |
| KDS | `lib/kds/KitchenDisplay.svelte` | Full screen, dark by default. Balanced columns ordered by priority then age. One tap per item step; Back and Served sit under a long press or ⋯. Start all / Station ready / Complete (3 s undo). Also: all-day panel, Recently done, stations, sounds and their unlock, text size, theme, full screen, and keyboard / bump-bar keys. |
| Hall board | `lib/kds/HallBoard.svelte` | Preparing and Ready numbers from the PII-free display queue and the `display:<slug>` ping. Controls auto-hide. |
| Approval alerts | `lib/orders/ApprovalAlerts.svelte` | For managers, app-wide: a chime per new order, a reminder every 60 s, a toast with View, and the Orders nav count. |

## Shared pieces added

- **`@ocopus/domain` `order-flow.ts`:**
  - transition tables, CI-diffed against `order.service.ts`;
  - `deriveReadiness` and `nextOrderVerb`;
  - priority weights, thresholds and poll intervals;
  - `isOpenSelfReport` and the status meta maps;
  - `NavItem.badge`.
- **`@ocopus/client-core`:**
  - orders models and calls;
  - the ref-counted socket manager, which accepts both acks and NestJS `joined` / `error` events, with the `useRoom` binding;
  - the refund-attempt store;
  - Web Audio alert sounds;
  - `zonedDayStart`;
  - device preferences.
- **`@ocopus/ui`:**
  - `PageTabs`, `StatStrip`, `ActivityList`, `ConnectionIndicator`, `ConfirmDialog` (an alertdialog), `KitchenTicket` + `ItemStatusGlyph`, `NumberBoard`, `SoundGate`;
  - option counts on `SegmentedControl`;
  - the Solar icons for the area.

## Where the build differs from the brief

| Brief | Built | Why |
|---|---|---|
| Peek panel on Open at ≥ 1280 | A row opens the order page | Not built yet; listed as a follow-up in PRD 04 §13. |
| `DateRangePicker` primitive | The DataTable's built-in date-range filter (From / To) | It already exists in `packages/ui`, with URL state. |
| Long tickets continue in the next column with "continued" | CSS columns break a long ticket across columns, without a continued header | The `continued` prop exists on `KitchenTicket`; it isn't wired yet. |
| Hall board light / dark | Dark only | A TV in a hall; the KDS has the light toggle. |
| Gateway guard from the server (BE-POS-06) | Not shown on the order page | Gateways are off at launch (`POS_API.gateways = false`), so no guard can be pending. |

## Known gaps

- Revenue figures are enforced in the UI only; server enforcement is BE-ORD-09. (VIEWER name masking and BE-ORD-10 dropped: VIEWER role removed (decision 2026-10-07).)
- The order-page Print menu offers Reprint KOT only. Receipt print and send stay on the till's success screen for now.
- The KDS needs a restaurant on the Pro plan. The screenshot and e2e fixtures upgrade through the platform admin's plan change.
