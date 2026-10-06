# Review notes: catalog, people and AI pages

Scope: 22 page docs under `current/pages/(protected)/[business]/[slug]/`, covering menu/*, inventory/*, customers/*, expenses/*, team/*, appointments/* and assistant/*. These notes feed `GAPS.md`. Snapshot date: 2026-10-06, branch `fix/pre-launch-audit`.

## Totals

| Table | P0 | P1 | P2 | Total |
|---|---|---|---|---|
| Must fix | 18 | 102 | 37 | 157 |
| Should add | 2 | 28 | 42 | 72 |

| Area | MF P0/P1/P2 | SA P0/P1/P2 |
|---|---|---|
| menu (4) | 4/20/7 | 0/6/7 |
| inventory (4) | 3/16/7 | 0/6/7 |
| customers (4) | 6/16/5 | 1/4/9 |
| expenses (3) | 2/16/4 | 0/3/4 |
| team (3) | 2/16/7 | 1/4/9 |
| appointments (2) | 0/10/3 | 0/3/4 |
| assistant (2) | 1/8/4 | 0/2/2 |

## Cross-cutting problems (3+ pages)

| # | Problem | Affected pages | Rebuild requirement |
|---|---|---|---|
| X-01 | A load error renders as an empty list or zeros. 403, `FEATURE_DISABLED` and `FEATURE_GRACE_READONLY` aren't distinguished, and one failing call in a shared `Promise.all` blanks the whole page. Examples: inventory 403 empties menu/items for salons; `GET /team/stats` 403 empties the team list. | All 22 | Use per-call settled loads, with distinct error, forbidden, feature-disabled and read-only states. |
| X-02 | UI role gating doesn't match the backend `@BusinessRoles`. Write actions are shown to everyone, or hidden only from viewer/accountant, and then 403. | All menu and inventory pages, customers, segments, campaigns, expenses/daily and monthly, all team pages, appointments, resources, assistant pages | Derive action visibility from one role/permission matrix generated from the backend. Inventory delete is owner-only, menu writes and availability toggles are MANAGER+, and agent routes exclude viewer and accountant. |
| X-03 | `userFriendlyError` (or a generic toast) replaces the server's `message` and `code`. `TEAM_*`, `LAST_OWNER`, plan-limit, 409 booked, 409 duplicate or in-use, and validation 400s are all hidden. | team, team/commissions, appointments, appointments/resources, assistant, menu/categories (delete with items, seed when categories exist) | Branch on `code` and show the server message for 400/409. |
| X-04 | Stale reads after a save. The 30 s client GET cache and the 30-60 s server TTL overwrite local state after a mutation (FE §4). | menu/categories, groups, items, modifiers, inventory/stock, purchase-orders, team, team/schedule, assistant, assistant/[sessionId] | Invalidate the cache after each mutation, and never route pollers through a shared GET cache. |
| X-05 | Search and filters run only over the loaded page or a 100-row cap. | menu/items, inventory/stock, purchase-orders, suppliers, team, team/schedule, appointments | Use server-side search and filters, with pagination. Some list APIs need a search param first (inventory has no name/SKU query). |
| X-06 | Edit skips validation that create enforces, and the update DTOs don't require it either: blank name, blank price saved as `price: null`. | menu/categories, items, modifiers | Use the same schema for create and edit. Backend: tighten the update DTOs. |
| X-07 | Exports use a relative `/api/...` URL and always 404 (FE-02). | customers, expenses/monthly, inventory/stock | Build export URLs from `PUBLIC_API_BASE`. |
| X-08 | `$state(data.…)` copies are never re-synced when the URL or load changes. Expenses get recorded against a day the user isn't viewing. | expenses/daily, monthly, reports | Derive from load data, or reset on navigation. |
| X-09 | Dates use the browser's local time or UTC instead of the business timezone. | expenses/daily, monthly, reports, campaigns (scheduling) | Format and query in the business timezone (see `formatting.md`). |
| X-10 | Feature gating is wrong or frontend-only. Menu `menu`/`services` is checked only in the layout (the backend has no gate). team/schedule gates on `team`, but the backend needs `scheduling`. | menu (4), team/schedule | Make UI gates match backend `@RequireBusinessFeature` slugs. Backend: decide whether menu routes need a gate. |
| X-11 | Dangling references. Deleting an item leaves its id in groups. The modifier library is linked to no item (CAT-32), and every edit gives options new ids, which then 400 on open orders. | menu/groups, modifiers, items | Keep option ids stable when editing. Show orphan state. Backend: CAT-32 linkage. |
| X-12 | Customer consent, unsubscribe and DSR are missing for the encrypted `Customer` record (CAT-11). | customers, customers/[customerId], campaigns | Needs backend work: a consent field, an unsubscribe route, and honouring `EndCustomer.marketingOptIn`. |
| X-13 | Half-built backend flows look finished in the UI: campaign send is a stub (CAT-11), suppliers have no backend (FE-06), the AI `create-order` tool always fails (AI-20), and commission is never reversed on refund (SCH-08). | campaigns, suppliers, purchase-orders/new, assistant pages, team/commissions | Don't ship UI for a flow the backend doesn't complete. Mark these as needs backend work. |
| X-14 | Hardcoded currency (`USD` / `$`). Charts are placeholders with no data behind them. | customers, segments, expenses/monthly, reports | Use the business currency from context, and only render charts that have real data. |

## Top P0s

| ID | Problem |
|---|---|
| `INVENTORY-PURCHASE-ORDERS-NEW-MF-01` | The suppliers call 404s in the same `Promise.all` as the other loads (FE-06), so no purchase order can be created. |
| `TEAM-MF-01` | The permission editor locks role defaults on and only toggles extras, which the backend ignores, so an owner can't restrict a member. Send the remaining list or `resetToRoleDefaults: true`, never `[]`. |
| `CUSTOMERS-SEGMENTS-MF-01` | `GET …/customers/segments` is shadowed by `@Get(':customerId')` (FE-10/CAT-14, still open), so campaigns always target everyone. |
| `CUSTOMERS-CAMPAIGNS-MF-01..03` | Send is a stub that marks recipients `sent`. There is no consent or unsubscribe check, and send isn't atomic, so a double click double-sends (CAT-11/12). |
| `MENU-ITEMS-MF-01` | Creating an item drops the combo, duration, staff, resource, tax and barcode fields (CAT-03). Edit saves them. |
| Also P0 | `MENU-ITEMS-MF-02` (blank price saved as null), `MENU-ITEMS-MF-03` (bulk price shadowed, FE-09), `MENU-ITEMS-MF-04` (inventory 403 blanks the catalog), `CUSTOMERS-SEGMENTS-MF-02` (preview shows ciphertext, CAT-27), `ASSISTANT-SESSIONID-MF-01` (approval resume can be sent twice and run a money tool twice, AI-06), `TEAM-MF-02` (stats 403 empties the list), `EXPENSES-DAILY-MF-01` (wrong day), plus exports (FE-02), suppliers (FE-06) |

## Launch-scope Should-add highlights

| Capability | Page | Backend |
|---|---|---|
| Recurring-expenses UI | expenses/daily | Create and edit exist (CAT-06 cron fixed). Listing recurring templates needs backend work (no `isRecurring` filter). |
| Campaign consent and unsubscribe | customers/campaigns | Needs backend work (CAT-11) |
| Supplier management | inventory/suppliers, purchase-orders/new | Needs backend work: no controller and no model (FE-06) |
| Revoke role-default permissions | team | Existing endpoint: `PATCH /team/:id/permissions` (subset, or `resetToRoleDefaults`) |
| Appointment `requiresResource` / `eligibleResourceIds` | menu/items, appointments | Read by `appointment.service.ts`. The menu DTOs don't validate them, and create drops them (CAT-03). |
| Cancel and no-show reason | appointments | Existing: `UpdateAppointmentStatusDto.reason` (max 500) is stored as `cancellationReason` but never displayed. |
| Manager-editable member (`PATCH /team/:id`) | team | Existing endpoint, unused by the UI |
| Shift and template edit/delete, pending-invitations list | team/schedule, team | Needs backend work |

## API functions with no caller (dead code)

| Module | Functions |
|---|---|
| `menu.ts` | `publishMenu`, `getCategoryById`, `getItemById`, `bulkUpdateAvailability`, `getModifierGroupById`, `getPOSLayout`, `reorderCategories` |
| `inventory.ts` | `getLowStockItems`, `getExpiringItems`, `getInventoryItemById`, `getInventoryItemBySku`, `getStockTransactions`, `lookupInventoryByBarcode`, `scanReceiveInventory`, `getSupplierById` |
| `purchase-order.ts` | `getAutoReorderRules`, `upsertAutoReorderRule` |
| `expense.ts` | `getExpenseCategoryById`, `updateExpenseCategory`, `getPendingExpenses`, `getExpenseById`, `markExpenseAsPaid` |
| `customer.ts` | `getCustomerById` |
| `loyalty.ts` | `processReferral` |
| `segment.ts` | `getSegmentById` |
| `campaign.ts` | `getCampaignById` |
| `team.ts` | `getTeamMemberById`, `addExistingUser`, `updateTeamMember` |
| `schedule.ts` | `bulkCreateShifts`, `getShiftConflicts`, `getOvertimeReport` |
| `appointment.ts` | `getAppointment` |

The rebuild needs several of these: pending-expense approval, mark expense paid, low-stock and expiry lists, barcode receive, auto-reorder rules, shift conflicts and overtime. They are listed as Should add rows on the owning pages.

## Called only from pages outside this set

| Function | Caller | Status |
|---|---|---|
| `menu.ts#addFavorite`, `removeFavorite` | `pos/new-order/+page.svelte` | Still unnamed in any doc. The pos/new-order owner should add them. |
| `loyalty.ts#redeemLoyaltyPoints` | `pos/new-order/+page.svelte` | Still unnamed in any doc. The pos/new-order owner should add it. |
| `menu.ts#savePOSLayout` | `lib/components/pos/ManageTabsDialog.svelte` (pos/new-order) | Named in the menu/groups doc |
| `menu.ts#bulkImportMenuItems`, `createMenuItem`, `seedDefaultCategories` | `lib/components/business-setup/menu-setup-step.svelte` | Named in the menu/items doc. business/setup should also list them. |
