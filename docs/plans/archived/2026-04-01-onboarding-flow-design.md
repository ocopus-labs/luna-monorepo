# Onboarding Flow — Design Document

**Goal:** New user goes from registration to processing their first real order in under 25 minutes.

**Architecture:** Multi-step wizard where each step makes real API calls. Business is created at Step 1, all subsequent steps configure that live business. Guided POS walkthrough uses driver.js for tooltip tour. Progress persisted in localStorage so users can resume across sessions.

---

## Flow Overview

```
Register → Verify Email → Dashboard (empty) → Setup Wizard (5 steps) → Guided First Order
```

### Key Decisions

- Step 1 creates the business via `POST /business`. Steps 2-5 configure it with real data.
- If user drops off at Step 3, they still have a working business + menu.
- Every step has "Skip for now" (except Step 1). Skipped items get sensible defaults.
- Progress saved to `localStorage` (resume across browser sessions).
- No new DB tables — onboarding status is implicit (business exists = wizard done, has orders = tour done).
- Post-verification redirects to `/dashboard` instead of `/login` (remove extra friction).

---

## Step 1: Business Essentials

Merges current Steps 1 & 2 into one. On "Next", creates the business.

**Fields:**
- Business name (required)
- Business type: restaurant, cafe, bar, salon, gym, retail, clinic, other
- Sub-type (if restaurant): fine-dining, casual, fast-casual, QSR, cloud-kitchen, etc.
- Logo upload (optional, skip)
- Country + City
- Address + Phone
- Timezone (auto-detected from country)
- Currency (auto-detected from country)

**API:** `POST /business` → returns `businessId`, `slug`, `type`

---

## Step 2: Menu Setup

Three options shown as segmented control (not cards):

### Option A: Start with a template
Grid of 6-8 template types based on business type:
- Restaurant/Cafe/Bar: Indian, Italian, Cafe, Bar, Bakery, Fast Food
- Salon: Salon Services
- Gym: Gym Classes

Click template → `POST /business/:id/menu/seed` with `{ template: "indian" }` → creates categories + 15-20 items with realistic names and prices.

### Option B: Add items manually
Inline form right in the wizard:
- Name, Price, Category (dropdown)
- "Add" button creates item immediately via API
- Running list of added items below the form
- Categories auto-seeded when first item is added

### Option C: Import from CSV
- Upload area or paste zone
- CSV format: `name, price, category, description`
- `POST /business/:id/menu/import` → bulk creates items

**Skip:** "I'll add items later" — user proceeds with empty menu. POS shows "Add your first item" prompt.

**Minimum to proceed:** 0 items (skip allowed), but show gentle nudge: "Your POS will be empty without menu items."

---

## Step 3: Tables

**Show only if business type supports dine-in** (restaurant, cafe, bar). Auto-skipped for salon/gym/clinic/retail.

- Slider with presets: 4 / 8 / 12 / 16 / 20 / Custom
- Preview grid shows numbered tables (T1, T2, T3...)
- Default capacity: 4 per table
- "Next" → `POST /business/:id/tables/bulk` with `{ count, defaultCapacity: 4 }`
- "I don't have dine-in" → skip

---

## Step 4: Payment & Tax

**Payment methods** (toggles):
- Cash: ON by default
- UPI: OFF (toggle ON → show VPA input)
- Card: OFF

**Tax regime** (radio):
- None (default)
- GST India → auto-set 5% for food, show GSTIN input (optional)
- VAT → show rate input
- Sales Tax → show rate input

**API:** `PATCH /business/:id/settings` with payment + tax config

---

## Step 5: Review & Launch

Summary of what was configured:
- "12 menu items across 4 categories" or "Menu not set up yet"
- "8 tables created" or "No tables (takeaway only)"
- "Accepting Cash + UPI" or "Cash only"
- "GST 5% configured" or "No tax configured"

Skipped items show: "Not configured — set up anytime in Settings"

**"Launch Your Business"** button → redirects to `/{type}/{slug}/pos/new-order?tour=true`

---

## Guided First Order (POS Tour)

Uses **driver.js** (~5KB) for tooltip walkthrough.

When POS loads with `?tour=true`:

1. Highlight table grid → "Tap a table to start a dine-in order" (skip if no tables)
2. Highlight menu items → "Add items from your menu"
3. Highlight "Send KOT" button → "Send the order to kitchen"

Tour is dismissible. Stored `tour-completed:{businessId}` in localStorage so it shows only once.

After first order submission:
- **Confetti animation** via `canvas-confetti` (~3KB)
- Toast: "Your first order is live!"
- Prompt: "Invite your team to help manage orders" with [Invite Staff] button

---

## UI Design

Full-viewport wizard, clean product-style layout (not card-based):

- Logo top-left, step indicator top-right (dots: filled/empty)
- Centered content area with generous whitespace
- Section title + subtitle describing what this step does
- Form controls / options inline (not wrapped in cards)
- Bottom navigation: [Skip for now] left-aligned, [Back] [Next] right-aligned
- Responsive: works on tablet + desktop

---

## Backend Additions

### New Endpoints

| Method | Endpoint | Body | Purpose |
|--------|----------|------|---------|
| POST | `/business/:id/menu/seed` | `{ template: string }` | Seed categories + sample items from template |
| POST | `/business/:id/menu/import` | `{ items: [{name, price, category, description?}] }` | Bulk CSV import |
| POST | `/business/:id/tables/bulk` | `{ count: number, defaultCapacity?: number }` | Create N tables with auto positions |

### Menu Templates (static config)

```
indian:     Starters(5), Main Course(5), Breads(3), Rice(2), Beverages(3), Desserts(2)
italian:    Antipasti(4), Pasta(5), Pizza(4), Mains(3), Beverages(2), Desserts(2)
cafe:       Hot Drinks(4), Cold Drinks(4), Snacks(4), Sandwiches(3), Pastries(3)
bar:        Cocktails(5), Mocktails(4), Spirits(3), Beer(3), Snacks(4)
bakery:     Breads(4), Cakes(4), Pastries(4), Cookies(3), Beverages(3)
fast-food:  Burgers(4), Wraps(3), Sides(4), Beverages(4), Combos(3)
salon:      Haircuts(4), Coloring(3), Treatments(3), Styling(3), Grooming(3)
gym:        Memberships(3), Personal Training(3), Group Classes(4), Add-ons(3)
```

### Modifications

- `menu.service.ts` — add `seedTemplate()` and `bulkImportItems()`
- `table.service.ts` — add `bulkCreate()`
- `business.service.ts` — remove auto expense category seeding from `create()` (move to wizard or keep as-is)

---

## Post-Verification Fix

Change `frontend/src/routes/(auth)/verify-email/+page.svelte`:
- After successful OTP verification → redirect to `/dashboard` instead of `/login`
- Better Auth creates a session on verification — user is already authenticated

---

## Progress Persistence

- Store wizard state in `localStorage` key `onboarding:{userId}`
- Save: `{ businessId, currentStep, highestStep, stepData: {...} }`
- On wizard mount: check localStorage, resume from last step
- On business creation (Step 1): save businessId
- On wizard completion: clear localStorage entry

---

## Dependencies

| Package | Size | Purpose |
|---------|------|---------|
| `driver.js` | ~5KB | POS tour tooltips + overlay |
| `canvas-confetti` | ~3KB | First order celebration |

Both installed in frontend only.
