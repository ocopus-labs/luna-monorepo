# Onboarding Flow — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Complete end-to-end onboarding: registration → setup wizard (5 steps with real API calls) → guided first order with driver.js tour + confetti.

**Architecture:** Extend the existing 2-step wizard at `/business/setup` to 5 steps. Step 1 creates the business, Steps 2-5 configure it via API. New backend endpoints for menu template seeding + bulk table creation. driver.js for POS tour, canvas-confetti for celebration. Progress in localStorage.

**Tech Stack:** NestJS (backend), SvelteKit + Svelte 5 runes (frontend), driver.js (~5KB), canvas-confetti (~3KB), Prisma

---

## Task 1: Backend — Menu template seeding endpoint

**Files:**
- Create: `apps/api/src/modules/menu/config/menu-templates.ts`
- Modify: `apps/api/src/modules/menu/menu.service.ts`
- Modify: `apps/api/src/modules/menu/menu.controller.ts`

**What to build:**

1. Create `menu-templates.ts` with static template data — each template has categories and items with realistic names/prices:
   - `indian`, `italian`, `cafe`, `bar`, `bakery`, `fast-food`, `salon`, `gym`
   - Each template: 4-6 categories, 15-20 items total

2. Add `seedTemplate(businessId, userId, template)` method to `MenuService`:
   - Validate template exists
   - Create categories from template
   - Create items under each category with names, descriptions, prices from template
   - Return `{ categories: number, items: number }`

3. Add `POST /business/:businessId/menu/seed-template` endpoint to controller:
   - Body: `{ template: string }`
   - Calls `menuService.seedTemplate()`
   - Returns `{ message, categoriesCreated, itemsCreated }`

4. Add `bulkImportItems(businessId, userId, items[])` method to `MenuService`:
   - Takes array of `{ name, price, category, description? }`
   - Creates categories as needed (group by category name)
   - Creates all items in one transaction
   - Returns `{ categories: number, items: number }`

5. Add `POST /business/:businessId/menu/import` endpoint:
   - Body: `{ items: [{ name, price, category, description? }] }`
   - Calls `menuService.bulkImportItems()`

**Commit:** `feat(menu): add template seeding and bulk import endpoints`

---

## Task 2: Backend — Bulk table creation endpoint

**Files:**
- Modify: `apps/api/src/modules/table/table.service.ts`
- Modify: `apps/api/src/modules/table/table.controller.ts`

**What to build:**

1. Add `bulkCreate(businessId, userId, count, defaultCapacity?)` method to `TableService`:
   - Creates tables T1 through TN
   - Auto-assigns grid positions (4 columns layout):
     - T1: {x:0,y:0}, T2: {x:1,y:0}, T3: {x:2,y:0}, T4: {x:3,y:0}
     - T5: {x:0,y:1}, etc.
   - Default capacity: 4
   - Default shape: 'square'
   - Creates all in one transaction
   - Returns created tables array

2. Add `POST /business/:businessId/tables/bulk` endpoint:
   - Body: `{ count: number, defaultCapacity?: number }`
   - Validate count: 1-50
   - Calls `tableService.bulkCreate()`
   - Returns `{ message, tables }`

**Commit:** `feat(table): add bulk table creation endpoint`

---

## Task 3: Frontend — Install dependencies

**Files:**
- Modify: `frontend/package.json`

**What to do:**

```bash
cd frontend && npm install driver.js canvas-confetti && npm install -D @types/canvas-confetti
```

**Commit:** `chore: add driver.js and canvas-confetti`

---

## Task 4: Frontend — Add API client functions for new endpoints

**Files:**
- Modify: `frontend/src/lib/api/menu.ts`
- Modify: `frontend/src/lib/api/table.ts`

**What to build:**

1. In `menu.ts`, add:
   ```typescript
   export async function seedMenuTemplate(businessId: string, template: string, options?: FetchOption) {
     const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
     return api.post(`/business/${businessId}/menu/seed-template`, { template });
   }

   export async function bulkImportMenuItems(businessId: string, items: { name: string; price: number; category: string; description?: string }[], options?: FetchOption) {
     const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
     return api.post(`/business/${businessId}/menu/import`, { items });
   }
   ```

2. In `table.ts`, add:
   ```typescript
   export async function bulkCreateTables(businessId: string, count: number, defaultCapacity?: number, options?: FetchOption) {
     const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
     return api.post(`/business/${businessId}/tables/bulk`, { count, defaultCapacity });
   }
   ```

3. Export from barrel `frontend/src/lib/api/index.ts`

**Commit:** `feat(api): add menu template, bulk import, bulk tables client functions`

---

## Task 5: Frontend — Wizard Step 2: Menu Setup component

**Files:**
- Create: `frontend/src/lib/components/business-setup/menu-setup-step.svelte`

**What to build:**

Svelte 5 component with three modes (segmented control):

**Template mode:**
- Grid of template options (icons + labels)
- Templates filtered by business type (restaurant types see Indian/Italian/etc., salon sees Salon Services)
- "Use this template" button → calls `seedMenuTemplate(businessId, template)`
- Shows success: "Created X items across Y categories"

**Manual mode:**
- Inline form: name (input), price (number input), category (dropdown or new)
- "Add Item" button → calls `createMenuItem(businessId, { name, price, categoryId })`
- Running list of added items below with count
- Category dropdown auto-populated after first item

**Import mode:**
- Textarea for CSV paste OR file upload
- CSV format helper text: "name, price, category, description"
- "Import" button → parse CSV → calls `bulkImportMenuItems(businessId, items)`
- Shows result: "Imported X items"

**Skip:** "I'll add items later" link at bottom

**Props:** `businessId: string`, `businessType: string`, `bind:completed: boolean`

**Commit:** `feat(wizard): add menu setup step component`

---

## Task 6: Frontend — Wizard Step 3: Tables Setup component

**Files:**
- Create: `frontend/src/lib/components/business-setup/tables-setup-step.svelte`

**What to build:**

- Only shown if business type supports tables (restaurant, cafe, bar)
- Slider/button group: 4 / 8 / 12 / 16 / 20 / Custom (number input)
- Preview grid: shows T1, T2, T3... in a 4-column grid layout
- Default capacity input (default: 4)
- "Create Tables" → calls `bulkCreateTables(businessId, count, capacity)`
- Shows success: "Created X tables"
- "I don't have dine-in" skip link

**Props:** `businessId: string`, `businessType: string`, `bind:completed: boolean`

**Commit:** `feat(wizard): add tables setup step component`

---

## Task 7: Frontend — Wizard Step 4: Payment & Tax component

**Files:**
- Create: `frontend/src/lib/components/business-setup/payment-tax-step.svelte`

**What to build:**

**Payment section:**
- Cash toggle (default: ON)
- UPI toggle → shows VPA input when ON
- Card toggle

**Tax section:**
- Radio: None (default) / GST India / VAT / Sales Tax
- GST: auto-fills 5% for food businesses, GSTIN input (optional)
- VAT/Sales Tax: rate % input

"Save & Continue" → `PATCH /business/:id/settings` with combined settings object

**Props:** `businessId: string`, `businessType: string`, `bind:completed: boolean`

**Commit:** `feat(wizard): add payment & tax setup step component`

---

## Task 8: Frontend — Wizard Step 5: Review & Launch component

**Files:**
- Create: `frontend/src/lib/components/business-setup/review-launch-step.svelte`

**What to build:**

Summary display with 4 sections:
- Menu: "X items across Y categories" or "Not set up yet"
- Tables: "X tables" or "No tables (takeaway only)" or "Not set up"
- Payment: "Cash + UPI" or "Cash only" etc.
- Tax: "GST 5%" or "No tax" etc.

Skipped items: "Set up anytime in Settings →" link

Big "Launch Your Business" button at bottom

**Props:** `businessId: string`, `businessSlug: string`, `businessType: string`, summary data from parent

**Commit:** `feat(wizard): add review & launch step component`

---

## Task 9: Frontend — Rewrite setup page to 5-step wizard

**Files:**
- Modify: `frontend/src/routes/(protected)/business/setup/+page.svelte`

**What to build:**

Major rewrite of the existing 2-step wizard to 5 steps:

1. Update `steps` array to 5 entries
2. Step 1 (Business Essentials): merge current Steps 1+2, on "Next" calls `POST /business` and stores `businessId`
3. Step 2 (Menu): renders `MenuSetupStep` with businessId
4. Step 3 (Tables): renders `TablesSetupStep` (auto-skip if type doesn't support)
5. Step 4 (Payment & Tax): renders `PaymentTaxStep`
6. Step 5 (Review & Launch): renders `ReviewLaunchStep`, "Launch" redirects to POS with `?tour=true`

**Key changes from current:**
- `localStorage` instead of `sessionStorage` (resume across sessions)
- Business creation moves from end-of-wizard to end-of-Step-1
- Each subsequent step has "Skip for now" option
- Final step redirects to `/${type}/${slug}/pos/new-order?tour=true`

**Commit:** `feat(wizard): rewrite to 5-step onboarding with real API calls`

---

## Task 10: Frontend — POS tour with driver.js

**Files:**
- Create: `frontend/src/lib/components/pos/pos-tour.svelte`
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/pos/new-order/+page.svelte`

**What to build:**

1. `pos-tour.svelte` component:
   - Reads `?tour=true` from URL
   - Checks `localStorage` for `tour-completed:{businessId}` — skip if already done
   - On mount, initializes driver.js with 3 steps:
     - Step 1: highlight table selector → "Tap a table to start a dine-in order"
     - Step 2: highlight menu grid → "Add items from your menu"
     - Step 3: highlight send KOT button → "Send the order to kitchen"
   - On tour complete or dismiss: set `tour-completed:{businessId}` in localStorage
   - Remove `?tour=true` from URL after tour starts

2. Modify POS page:
   - Import and render `<PosTour businessId={data.businessId} />` 
   - After first order submission: fire `canvas-confetti` + show toast "Your first order is live!"
   - Show "Invite your team" button after confetti

**Commit:** `feat(pos): add guided first-order tour with driver.js + confetti`

---

## Task 11: Frontend — Fix verify-email redirect

**Files:**
- Modify: `frontend/src/routes/(auth)/verify-email/+page.svelte`

**What to build:**

After successful OTP verification, redirect to `/dashboard` instead of `/login`.

Find the success handler and change `goto('/login')` to `goto('/dashboard')`.

**Commit:** `fix(auth): redirect to dashboard after email verification`

---

## Execution Order

Tasks 1-2 (backend) can run in parallel.
Task 3 (deps) is independent.
Tasks 4-8 (frontend components) depend on Tasks 1-3.
Task 9 (wizard rewrite) depends on Tasks 5-8.
Task 10 (POS tour) depends on Task 3.
Task 11 (verify redirect) is independent.

Recommended order: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 11
