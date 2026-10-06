# Tables — Layout

- **Route:** `/[business]/[slug]/tables/layout` · **File:** `frontend/src/routes/(protected)/[business]/[slug]/tables/layout/+page.svelte` (+ `+page.ts`; parent `tables/+layout.svelte`; `/tables` → 307 here via `tables/+page.ts`)
- **Area:** Tables / floor management

## Purpose
Staff manage the business's tables here:
- See each table's live status, seated time and running bill.
- Start or open the table's order, seat a reserved party, or free a table.
- Create, edit and delete tables.
- Generate table QR codes for self-ordering.

The drag-and-drop floor plan is **parked**: the code exists but isn't rendered. Its model is documented below so the rebuild can restore it.

## Access
- **Who:** staff session with business membership. The page doesn't check roles in the UI.
- **Backend roles:** the whole controller carries `@RequireBusinessFeature('tables')`.
  | Endpoint | Roles |
  |---|---|
  | `GET …/tables`, `…/tables/stats` | any member |
  | `POST …/tables`, `PATCH …/tables/:id` | BUSINESS_OWNER, FRANCHISE_OWNER, MANAGER |
  | `PATCH …/tables/:id/status`, `POST …/session/end` | BUSINESS_OWNER, FRANCHISE_OWNER, MANAGER, STAFF |
  | `DELETE …/tables/:id` | **BUSINESS_OWNER, FRANCHISE_OWNER only** |
  | `POST …/qr/table/:tableId`, `POST …/qr/tables/all` (no feature gate) | SUPER_ADMIN, FRANCHISE_OWNER, BUSINESS_OWNER, MANAGER |
- **Feature gate:** the route prefix `/tables` maps to `tables`. If it's disabled, the user is redirected to `/[business]/[slug]/dashboard?feature_disabled=tables`. See [permissions-and-features](../../../../../../global/permissions-and-features.md).
- **Tab bar** (`tables/+layout.svelte`):
  - Always: Layout.
  - Reservations and Waitlist only if `enabledFeatures` includes `reservations`, or `enabledFeatures` is empty (meaning unknown).
  - With only one tab, the bar is hidden.

## Inputs
- **Route params:** `business`, `slug`.
- **Query params:** none.
- **Parent layout data used:** `businessId`, `business.settings.currency` (default `USD`) for money formatting ([formatting](../../../../../../global/formatting.md)), `enabledFeatures`, `businessType` (tab links).

## Data loaded
| When | Call | Purpose | Notes |
|---|---|---|---|
| load | `GET /business/:businessId/tables` (`lib/api/table.ts#getTables`) | All tables, with `currentSession.currentTotal/itemCount` resolved server-side | SvelteKit `fetch`, so no client cache. Server `@HttpCacheTTL(10)`. |
| load, in parallel | `GET /business/:businessId/tables/stats` (`table.ts#getTableStats`) | `{total, available, occupied, reserved, maintenance, out_of_service}` | Server TTL 15s. **Returned but unused**: the KPIs are computed client-side. |

If either call fails: `tables: []`, zeroed stats, and `error` is set. `error` isn't rendered, so the page shows the "No tables" empty state.

**Data model (`Table`):**
- `id`, `tableNumber`, `displayName`, `capacity`
- `status`: `available | occupied | reserved | maintenance | out_of_service`
- `position {x, y, floor?, section?}`
- `shape`: `square | round | rectangle | oval`
- `dimensions?`, `settings?` (`minPartySize`, `maxPartySize`, `isReservable`, `defaultTurnoverTime`, `notes`)
- `currentSession? {orderId, orderNumber, startedAt, customerCount?, currentTotal?: number|null, itemCount?}`
- `qrCode? {url, dataUrl, generatedAt}`, `maintenanceLog?`

## Client state
- `tables`: a local copy of `data.tables`, mutated from API responses. It isn't refetched after mutations.
- **KPIs** (computed client-side): total, available, occupied, reserved, maintenance. `out_of_service` isn't counted.
- **`sections`:** unique `position.section` values plus `'Main Hall'`.
- **Add form:**
  - Fields: `tableNumber`, `displayName`, `capacity` (4), `section`, `shape`.
  - Opening it suggests the next number: the highest trailing integer across `tableNumber`s + 1, as `T-{n}` / `Table {n}`. Section defaults to the first section.
- **Edit dialog:** `editingTable` (a shallow copy of the table) and `editTableQr`.
- **Confirm dialogs:** delete target, seat-reserved target.
- **Card grid** (`components/pos/TableServiceGrid.svelte`):
  - Filters: `search` (displayName/tableNumber), `statusFilter`, `areaFilter` (section).
  - `sort`: `number` (natural), `longest` (seated minutes descending), `highest` (`currentTotal` descending).
  - Seated time ticks every 60s. The bill doesn't change between fetches. A `null` total shows as unknown, never 0.
  - Size label: ≤4 Small, ≤6 Medium, otherwise Large.
- **Parked floor-plan state:** `selectedSection`, `pendingPositionChanges: Map<tableId,{x,y}>`, `isSavingLayout`.
- **Persistence:** none.

## User actions
| Action | Preconditions | Call | On success | On failure |
|---|---|---|---|---|
| Start Order (card) | status `available` | none | `goto /[business]/[slug]/pos/new-order?table=<id>` | — |
| View Order (card) | `occupied` with `currentSession.orderId` | none | `goto …/orders/<orderId>` | — |
| Seat Party (card) | `reserved` | Confirm dialog, then `PATCH /business/:businessId/tables/:id/status` `{status:'occupied'}` (`table.ts#updateTableStatus`) | Local status set to occupied, `goto pos/new-order?table=<id>` | Toast "Failed to seat party" |
| Free (card) | `occupied` | `PATCH …/tables/:id/status` `{status:'available'}` | Row replaced. The server clears `currentSession`. | Toast via `userFriendlyError` ([errors](../../../../../../global/errors.md)) |
| Open edit (card body / menu "Edit table") | — | none | Opens the dialog and shows the stored `qrCode` | — |
| Add Table | number and displayName non-empty | `POST /business/:businessId/tables` (`table.ts#createTable`) `{tableNumber, displayName, capacity, shape, position:{x,y,section}}`. The position comes from `findFreePosition` (see below). | Appended. Toast. Dialog closes. | Toast, dialog stays open |
| Save Changes (edit) | — | `PATCH /business/:businessId/tables/:id` (`table.ts#updateTable`) `{tableNumber, displayName, capacity, position}` | Row replaced. Dialog closes. | Toast |
| Change status (edit dialog) | — | If occupied → available with a session: `POST …/tables/:id/session/end` `{}` (`table.ts#endTableSession`). Otherwise `PATCH …/tables/:id/status`. Fires on select, not on Save. | Row and dialog updated | Toast |
| End Session & Free Table | `occupied` with a session | `POST …/tables/:id/session/end` | Status `available`, session cleared | Toast |
| Generate / Regenerate QR | — | `POST /business/:businessId/qr/table/:tableId` (`lib/api/qr.ts#generateTableQr`) → `{url, dataUrl}` | QR shown in the dialog (the card's "QR code" menu opens the dialog first) | Toast |
| Download QR | QR present | none | Downloads `qr-<name>.png` from the data URL | — |
| Print QR | QR present | none | Opens a window with the name, image and "Scan to order", then calls `print()` | Silent if the pop-up is blocked |
| Generate All QRs | ≥1 table | `POST /business/:businessId/qr/tables/all` (`qr.ts#generateAllTableQrs`) → `{count}` | Toast "Generated QR codes for N tables" | Toast |
| Delete | Not occupied (the button and menu item are disabled) | ConfirmDialog, then `DELETE /business/:businessId/tables/:id` (`table.ts#deleteTable`) | Removed. Edit dialog closes. | Toast. The server also rejects occupied tables (400). |
| Save Layout (parked) | `pendingPositionChanges.size > 0` | One `PATCH …/tables/:id` `{position:{…existing, x, y}}` per changed table, via `Promise.allSettled` | Toast "Layout saved". Pending map cleared, **including failures**. | Toast "N position update(s) failed" |
| Discard (parked) | pending changes | none | `tables` reset to `data.tables` | — |

**`findFreePosition(section)`** for new tables:
- Walks a 4-column grid starting at (100, 100), with 120 px spacing.
- Takes the first slot where no table in the same section sits within 80 px on both axes.
- Fallback: `x = 100 + count×120, y = 100`.

## Floor plan (parked; `components/pos/TableFloorPlan.svelte` + `FloorPlanTable.svelte`)
| Aspect | Behaviour |
|---|---|
| Coordinate space | Logical canvas 1200×800. `position.x/y` are table centres in canvas units, clamped to [50, W−50] × [50, H−50]. |
| Sections | Section filter, bindable `selectedSection`. Empty means all. Default list `Main Hall, Patio, Bar, VIP` unless one is passed in. |
| Shape and size | `shape` only distinguishes round/oval from square/rectangle. Size is derived from `capacity` (≤2, ≤4, ≤6, ≤8, >8 bands). `dimensions` is ignored. There's **no resize**. |
| Edit mode | Bindable `isEditMode` toggle. Dragging works only in edit mode. |
| Drag | Pointer-down on a table records the offset. Pointer-move computes `(client − canvasOrigin − pan)/scale − offset`, snaps to a 20-unit grid when `showGrid` is on, then clamps. Pointer-up emits `onTablePositionChange(id,{x,y})`, which the page queues in `pendingPositionChanges` and applies optimistically. Nothing is saved until "Save Layout". |
| Pan / zoom | Dragging the empty canvas pans. Ctrl/⌘+wheel zooms ±0.1 within [0.5, 2]. Buttons: zoom in, zoom out, reset (scale 1, pan 0). |
| Keyboard | Arrows cycle focus through tables in row-major order (80-unit Y bands, then X). Enter/Space selects. `+`/`=` zooms in, `-` zooms out, `0` resets. |
| Table popover | Per status: Start Order, View Order + Free, Seat Party. Same callbacks as the cards. |
| Stats | Per section: total, available, occupied, reserved. |

While the floor plan is parked, nothing changes `position.x/y` after a table is created. Editing a table's section changes only `position.section`.

## UI states
- **Loading:** blocking load.
- **Empty:**
  - No tables: "No tables — Add tables to set up your floor plan" (no action button).
  - Filtered grid: its own no-results message.
- **Error:** shows as empty (see Known issues).
- **Forbidden:** STAFF/VIEWER see Add, Edit, Delete and QR controls and get 403. MANAGER sees Delete and gets 403. `FEATURE_GRACE_READONLY` and `RATE_LIMITED` appear only as generic toasts.
- **Busy:** spinners on Add/Save, QR generation and Save Layout.
- **Offline:** no special handling ([offline](../../../../../../global/offline.md)).

## Realtime
None. There's no socket or polling. Changes made elsewhere (POS seating a table, QR orders, reservations being seated) appear only after navigating away and back. The server list cache is 10s.

## Validation rules
| Rule | Where |
|---|---|
| Table number and display name required | Add only. Edit has no checks. |
| Capacity: `min=1 max=20` | Input attributes only, not enforced |
| Delete blocked when occupied | UI and server |
| Server DTO rules, including duplicate table numbers | Surfaced through `userFriendlyError` |

## Navigation
- **Reached from:**
  - Sidebar "Tables" (`/tables` → 307 here).
  - Bottom nav "Tables".
  - Business-setup review step.
- **Links / goes to:**
  - `pos/new-order?table=<id>`
  - `orders/<orderId>`
  - Tabs: `tables/reservations`, `tables/waitlist`

## Design references
Visual references (inspiration, not spec): [R04](../../../../../../../design-refs/R04-floor-plan-table-details.png).
- **Section tabs (R04 floor tabs):** one tab per `position.section`, as TBL-FR-41. `position.floor` also exists in the table DTO but nothing sets it, so sections, not floors, drive the tabs; with no sections there is one canvas.
- **Legend and tiles (R04):** a legend from the table status map (`available`, `occupied`, `reserved`, `maintenance`, `out_of_service`). Occupied tiles show `currentSession.currentTotal` in ₹ ("—" when `null`) and the time since `currentSession.startedAt`. Reserved tiles show the next booking time from the `reservations[]` that `GET …/tables` embeds (`TABLES-LAYOUT-SA-06`).
- **Details panel (R04):** selecting a table opens a side panel. For an occupied table: order number, customer, order type, payment status, item lines with per-item kitchen status (`items[].status`), Add items, print bill and take payment (`TABLES-LAYOUT-SA-05`). For other statuses: the card actions (Start order, Seat party, Set available).
- **Panel totals:** the order's server `pricing` (discount → service charge → CGST + SGST), never recomputed. R04's "Member discount (10%)" is whatever loyalty, coupon or manual discount was priced.
- **"Late served" (R04):** only if the order has `estimatedCompletionTime` (`KITCHEN-DISPLAY-ORDERS-SA-03`); otherwise omitted.
- R04's "Add Order" is Start order on the POS. The store selector and OPEN pill belong to the app shell (business switcher; open or closed from business hours).

## Known issues and rebuild notes
- **Stale data.** No realtime and no refresh. Add table-status realtime or a refetch when the page becomes visible. The server `@HttpCacheTTL(10)` on `GET /tables` is never invalidated, so a reload right after a change can be up to 10s stale ([09-frontend-contract](../../../../../../../../api-audit/09-frontend-contract.md) §4).
- **Edits leak before save.** The edit dialog copies the table shallowly, so `bind:value={editingTable.position.section}` writes into the list's own `position` object. A section edit shows in the grid before Save and stays after Cancel.
- **Status saves outside the form.** The edit dialog's status select saves immediately, separately from "Save Changes". It also doesn't catch errors from `handleEndSession`, and mixes edit and save semantics.
- **Generate All QRs** doesn't refresh `tables[].qrCode`, so opening a table afterwards shows "No QR code generated yet".
- **Save Layout** clears pending changes even when some fail, losing those moves silently.
- **Wasted and hidden loads:** `stats` is loaded but unused. The load `error` is never shown.
- **No role gating** for MANAGER-only edit/QR or owner-only delete. Gate on role and handle 403 codes (`FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`).
- **Seat Party** from a reserved table sets the table occupied without touching the reservation (no `POST …/reservations/:id/seat`). The reservation stays `confirmed` or `pending`.
- **Rebuild of the floor plan:** decide whether `dimensions` and a resize gesture are needed. The current model has no resize or rotation, and size comes from capacity.
- The print window writes raw HTML with an unescaped table name (`document.write`). Escape it, or use a print route.

## Must fix in the rebuild

| ID | Priority | Problem today | Required behaviour | Source |
|---|---|---|---|---|
| `TABLES-LAYOUT-MF-01` | P1 | No realtime or refresh; server `@HttpCacheTTL(10)` on `GET /tables` is never invalidated, so other terminals' seat/end changes are invisible. | Table-status realtime or refetch on focus, uncached. | 09-frontend-contract §4 |
| `TABLES-LAYOUT-MF-02` | P1 | Edit dialog copies the table shallowly: section edits leak into the grid before Save and stay after Cancel. | Edit a deep copy; commit on Save only. | Known issues |
| `TABLES-LAYOUT-MF-03` | P1 | Status select in the edit dialog saves immediately, outside Save; `handleEndSession` errors uncaught. | One save model; surface errors. | Known issues |
| `TABLES-LAYOUT-MF-04` | P1 | Save Layout clears pending moves even when some PATCHes fail, losing them silently. | Keep failed moves pending and report them. | Known issues |
| `TABLES-LAYOUT-MF-05` | P1 | Seat Party on a reserved table marks it occupied but never calls `POST …/reservations/:id/seat`; reservation stays `confirmed`/`pending`. | Seating a reserved table seats the reservation. | Known issues |
| `TABLES-LAYOUT-MF-06` | P1 | No role gating: edit/QR (MANAGER+) and delete (owner/franchise owner only, not MANAGER or SUPER_ADMIN) are shown to all and 403. Load `error` never shown (empty "No tables"). | Gate by backend role; error state; handle `FEATURE_DISABLED`, `FEATURE_GRACE_READONLY`, `RATE_LIMITED`. | routes.json; Access |
| `TABLES-LAYOUT-MF-07` | P1 | Print window `document.write`s an unescaped table name (HTML injection). | Escape, or use a print route. | Known issues |
| `TABLES-LAYOUT-MF-08` | P2 | Generate All QRs doesn't refresh `tables[].qrCode`. | Refresh after generation. | Known issues |
| `TABLES-LAYOUT-MF-09` | P2 | `stats` loaded but unused (KPIs recomputed client-side). | Use the server stats or drop the call. | Data loaded |

## Should add

| ID | Priority | Capability | Backend support | Source |
|---|---|---|---|---|
| `TABLES-LAYOUT-SA-01` | P2 | View/download a table's existing QR without regenerating. | existing `GET …/qr/table/:tableId` (any member); `qr.ts#getTableQr` has no caller | coverage |
| `TABLES-LAYOUT-SA-02` | P2 | Maintenance log entry (MANAGER+) when setting `maintenance`/`out_of_service`. | existing `POST …/tables/:id/maintenance`; `table.ts#addMaintenanceLog` has no caller | coverage |
| `TABLES-LAYOUT-SA-03` | P2 | Table detail (session, order, maintenance history) by id/number. | existing `GET …/tables/:id`, `…/tables/number/:n`; `table.ts#getTableById`, `#getTableByNumber` have no caller | coverage |
| `TABLES-LAYOUT-SA-04` | P2 | Bulk-create tables from this page (today only in business setup). | existing `POST …/tables/bulk` (`table.ts#bulkCreateTables`, called only by `business-setup/tables-setup-step.svelte`) | coverage |
| `TABLES-LAYOUT-SA-05` | P1 | Table details panel: selecting an occupied table shows its open order (number, customer, type, payment status, item lines with per-item kitchen status and modifiers, server totals) with Add items, print bill and take payment, without leaving the floor. | Existing (`currentSession.orderId` from `GET …/tables`; `GET …/orders/:orderId` with `items[].status`; `POST …/orders/:orderId/items`; `POST …/payments`; `GET …/payments/:paymentId/receipt`) | design-refs R04 |
| `TABLES-LAYOUT-SA-06` | P2 | Next booking time on a table's tile (reserved, or available with a booking later today). | Existing (`GET …/tables` includes today's `reservations[]` in `pending`/`confirmed`/`seated`, ordered by `reservationTime`); "today" is the server's UTC date (`table.service.ts` `findAll`), so needs backend work for the business-timezone day | design-refs R04 |
