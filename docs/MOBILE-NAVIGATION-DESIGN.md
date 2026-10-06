# Mobile Navigation & Responsive UX Design

**Date:** 2026-04-07
**Status:** Design — Ready for Implementation

---

## Table of Contents

- [Current State](#current-state)
- [Design Decision](#design-decision)
- [Bottom Navigation Bar](#bottom-navigation-bar)
- [POS Mobile Layout](#pos-mobile-layout)
- [Non-POS Mobile Layout](#non-pos-mobile-layout)
- [Touch & Gesture Patterns](#touch--gesture-patterns)
- [Responsive Data Tables](#responsive-data-tables)
- [Breakpoint Strategy](#breakpoint-strategy)
- [Implementation Plan](#implementation-plan)

---

## Current State

### What's Already Implemented

| Feature | Status | Details |
|---------|--------|---------|
| Mobile detection | Done | `IsMobile` hook via `MediaQuery` (< 768px) |
| Sidebar → Sheet on mobile | Done | Sidebar transforms to `Sheet.Root` drawer on mobile |
| Hamburger trigger | Done | `Sidebar.Trigger` (PanelLeftIcon) always visible |
| POS responsive grid | Done | 1→2→3→4 column grid across breakpoints |
| POS order summary drawer | Done | Fixed bottom `Drawer` on mobile, right panel on desktop |
| Menu item dual layout | Done | Horizontal card on mobile, vertical card on desktop |
| Dropdown repositioning | Done | `side={sidebar.isMobile ? 'bottom' : 'right'}` |
| PWA install prompt | Done | Bottom-right fixed prompt for app install |
| Keyboard shortcuts | Done | F1–F10 shortcuts for POS operations |
| Breadcrumb hiding | Done | `hidden md:block` on breadcrumbs |

### What's Missing

| Feature | Impact | Priority |
|---------|--------|----------|
| Bottom navigation bar | High — thumb-reachable nav for mobile POS | P0 |
| Swipe gestures | Medium — sidebar open/close, category navigation | P1 |
| Sticky category tabs | Medium — keeps menu categories visible while scrolling | P1 |
| Responsive data tables | Medium — card view fallback for small screens | P1 |
| Back button navigation | Low — nested route helper for deep pages | P2 |
| Landscape mode handling | Low — orientation-specific layouts | P2 |
| Haptic feedback | Low — tactile response on touch actions | P3 |

---

## Design Decision

### Desktop (>1024px): Collapsible Sidebar

Current implementation — no changes needed.

```
┌──────┬──────────────────────────────┐
│      │  Header / Breadcrumbs        │
│ Side │──────────────────────────────│
│ bar  │                              │
│      │     Main Content Area        │
│ 256px│                              │
│      │                              │
└──────┴──────────────────────────────┘
```

### Tablet (768–1024px): Overlay Sidebar

Sidebar hidden by default. Hamburger opens it as overlay (already works via Sheet).

```
┌─────────────────────────────────────┐
│ [≡]  Header / Breadcrumbs           │
│─────────────────────────────────────│
│                                     │
│         Main Content Area           │
│         (full width)                │
│                                     │
│                                     │
└─────────────────────────────────────┘
```

### Mobile (<768px): Bottom Navigation + Drawer

New pattern — bottom nav for primary actions, hamburger drawer for secondary.

```
┌─────────────────────────────────────┐
│ [≡]  Page Title            [icons]  │
│─────────────────────────────────────│
│                                     │
│         Main Content Area           │
│         (full width, scrollable)    │
│                                     │
│                                     │
├─────────────────────────────────────┤
│  🏠 Home  🛒 POS  📋 Orders  ⚙ More │
└─────────────────────────────────────┘
```

---

## Bottom Navigation Bar

### Component: `BottomNav.svelte`

**Visibility:** Only on mobile (< 768px), only on `(protected)` routes.

**Tabs vary by user context:**

#### POS Staff / Captain

| Tab | Icon | Route | Badge |
|-----|------|-------|-------|
| POS | `ShoppingBag` | `/[biz]/[slug]/pos/new-order` | — |
| Orders | `ClipboardList` | `/[biz]/[slug]/orders/pending` | Pending count |
| Tables | `LayoutGrid` | `/[biz]/[slug]/tables/layout` | Occupied count |
| KDS | `ChefHat` | `/[biz]/[slug]/kitchen-display/orders` | Active count |
| More | `Menu` | Opens drawer | — |

#### Manager / Owner

| Tab | Icon | Route | Badge |
|-----|------|-------|-------|
| Dashboard | `BarChart3` | `/[biz]/[slug]/dashboard` | — |
| POS | `ShoppingBag` | `/[biz]/[slug]/pos/new-order` | — |
| Orders | `ClipboardList` | `/[biz]/[slug]/orders/pending` | Pending count |
| Team | `Users` | `/[biz]/[slug]/team` | — |
| More | `Menu` | Opens drawer | — |

#### "More" Drawer Contents

Full navigation menu (mirrors sidebar) shown in a bottom Sheet:
- Menu Management
- Inventory
- Customers
- Expenses
- Cash Drawer
- Tables & Reservations
- Kitchen Display
- Settings
- Analytics

### Design Specs

```
┌─────────────────────────────────────────────┐
│                                             │
│  ┌─────┐  ┌─────┐  ┌─────┐  ┌─────┐  ┌───┐│
│  │ 🛒  │  │ 📋  │  │ 🪑  │  │ 👨‍🍳 │  │ ≡ ││
│  │ POS │  │Order│  │Table│  │ KDS │  │More││
│  └─────┘  └─────┘  └─────┘  └─────┘  └───┘│
│                                             │
│  Height: 64px (safe-area-inset-bottom)      │
│  Background: bg-background/95 backdrop-blur │
│  Border: border-t border-border             │
│  Active: text-primary, inactive: text-muted │
│  Badge: absolute -top-1 -right-1, bg-red    │
└─────────────────────────────────────────────┘
```

### Component Structure

```svelte
<!-- BottomNav.svelte -->
<script lang="ts">
  import { page } from '$app/stores';
  import { IsMobile } from '$lib/hooks/is-mobile.svelte';

  const isMobile = new IsMobile();

  interface NavItem {
    label: string;
    icon: Component;
    href: string;
    badge?: number;
    action?: 'drawer';
  }

  let { items, businessBase }: { items: NavItem[]; businessBase: string } = $props();
</script>

{#if isMobile.current}
  <nav class="fixed bottom-0 inset-x-0 z-50 border-t border-border
              bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80
              pb-[env(safe-area-inset-bottom)]">
    <div class="flex items-center justify-around h-16">
      {#each items as item}
        {#if item.action === 'drawer'}
          <button onclick={openMoreDrawer} class="flex flex-col items-center gap-1 px-3 py-2">
            <item.icon class="h-5 w-5" />
            <span class="text-[10px] font-medium">{item.label}</span>
          </button>
        {:else}
          <a href="{businessBase}{item.href}"
             class="flex flex-col items-center gap-1 px-3 py-2 relative
                    {isActive(item.href) ? 'text-primary' : 'text-muted-foreground'}">
            <item.icon class="h-5 w-5" />
            {#if item.badge}
              <span class="absolute -top-1 right-0 bg-destructive text-destructive-foreground
                           text-[9px] font-bold rounded-full min-w-[18px] h-[18px]
                           flex items-center justify-center px-1">
                {item.badge > 99 ? '99+' : item.badge}
              </span>
            {/if}
            <span class="text-[10px] font-medium">{item.label}</span>
          </a>
        {/if}
      {/each}
    </div>
  </nav>
{/if}
```

### Layout Integration

Add to `(protected)/[business]/[slug]/+layout.svelte`:

```svelte
<!-- After main content, before closing tags -->
<BottomNav items={navItems} businessBase={`/${business}/${slug}`} />

<!-- Add bottom padding to main content to prevent overlap -->
<main class="... pb-20 md:pb-0">
  ...
</main>
```

---

## POS Mobile Layout

The POS already has good mobile handling. These are refinements:

### Sticky Category Tabs

Categories currently scroll horizontally. Make them sticky below the header:

```svelte
<!-- Category bar: sticky on mobile -->
<div class="sticky top-0 z-30 bg-background border-b md:static md:border-0">
  <div class="flex overflow-x-auto gap-1 p-2 scrollbar-hide">
    {#each categories as cat}
      <button class="shrink-0 px-3 py-2 rounded-full text-sm font-medium
                     {active === cat.id ? 'bg-primary text-primary-foreground' : 'bg-muted'}">
        {cat.name}
      </button>
    {/each}
  </div>
</div>
```

### Floating Cart Button

When the bottom drawer (order summary) is closed, show a floating button with item count:

```
┌─────────────────────────────────────┐
│ [≡]  POS - New Order       [🔍]    │
│─────────────────────────────────────│
│ ┌──────────────────────────────┐    │
│ │ 🍔All  🥗Starters  🍛Mains  │    │  ← Sticky category tabs
│ └──────────────────────────────┘    │
│                                     │
│ ┌─────┐ ┌─────┐ ┌─────┐            │
│ │Item │ │Item │ │Item │            │
│ │ $12 │ │ $15 │ │ $18 │            │  ← Responsive grid
│ └─────┘ └─────┘ └─────┘            │
│ ┌─────┐ ┌─────┐ ┌─────┐            │
│ │Item │ │Item │ │Item │            │
│ │ $22 │ │ $9  │ │ $14 │            │
│ └─────┘ └─────┘ └─────┘            │
│                                     │
│                        ┌──────────┐ │
│                        │ 🛒 3     │ │  ← Floating cart FAB
│                        │  ₹450    │ │
│                        └──────────┘ │
├─────────────────────────────────────┤
│  🛒 POS  📋 Orders  🪑 Tables  ≡   │  ← Bottom nav
└─────────────────────────────────────┘
```

```svelte
<!-- Floating cart button (mobile only, when drawer closed) -->
{#if isMobile.current && cartItems.length > 0 && !drawerOpen}
  <button onclick={() => drawerOpen = true}
          class="fixed bottom-20 right-4 z-40
                 bg-primary text-primary-foreground
                 rounded-2xl px-4 py-3 shadow-lg
                 flex items-center gap-2
                 active:scale-95 transition-transform">
    <ShoppingCart class="h-5 w-5" />
    <span class="font-semibold">{cartItems.length}</span>
    <span class="text-sm">·</span>
    <span class="font-semibold">{formatCurrency(cartTotal)}</span>
  </button>
{/if}
```

### Mobile POS Spacing Adjustments

```css
/* Increase touch targets on mobile POS */
@media (max-width: 768px) {
  /* Menu item add button: minimum 44px touch target */
  .pos-add-btn {
    min-height: 44px;
    min-width: 44px;
  }

  /* Category pills: larger padding */
  .category-pill {
    padding: 10px 16px;
  }

  /* Order item row: taller for touch */
  .order-item-row {
    min-height: 52px;
  }
}
```

---

## Non-POS Mobile Layout

For settings, analytics, team, and other management pages:

### Pattern: Hamburger → Slide-In Drawer

Already implemented via the sidebar Sheet. No changes needed for basic navigation.

### Refinements Needed

#### Page Headers with Back Button

Deep nested routes (e.g., `/settings/kitchen-stations/[id]`) need a back button on mobile:

```svelte
<!-- MobilePageHeader.svelte -->
<script lang="ts">
  import { IsMobile } from '$lib/hooks/is-mobile.svelte';
  import { ArrowLeft } from '@lucide/svelte';

  const isMobile = new IsMobile();
  let { title, backHref }: { title: string; backHref?: string } = $props();
</script>

{#if isMobile.current && backHref}
  <div class="flex items-center gap-3 px-4 py-3 border-b">
    <a href={backHref} class="p-1 -ml-1 rounded-lg hover:bg-muted">
      <ArrowLeft class="h-5 w-5" />
    </a>
    <h1 class="text-lg font-semibold truncate">{title}</h1>
  </div>
{/if}
```

#### Settings as Stacked Cards

On mobile, settings groups should stack as tappable cards instead of side-by-side panels:

```
Desktop:                          Mobile:
┌──────┬─────────────┐           ┌─────────────────────┐
│ Nav  │  Content    │           │ ← Settings          │
│      │             │           │─────────────────────│
│ Pay  │  Payment    │           │ 💳 Payments        → │
│ Tax  │  Settings   │           │ 🧾 Tax             → │
│ Loy  │  Form...    │           │ ⭐ Loyalty          → │
│ API  │             │           │ 🔑 API Keys        → │
│      │             │           │ ⚙ Features         → │
└──────┴─────────────┘           │ 🍳 Kitchen Stations→ │
                                  └─────────────────────┘
```

---

## Touch & Gesture Patterns

### Swipe to Open Sidebar

Add touch gesture support to open the sidebar drawer on mobile:

```svelte
<!-- In layout, add swipe detection -->
<script lang="ts">
  let touchStartX = 0;
  let touchStartY = 0;

  function onTouchStart(e: TouchEvent) {
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  }

  function onTouchEnd(e: TouchEvent) {
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = Math.abs(e.changedTouches[0].clientY - touchStartY);

    // Right swipe from left edge (within 30px) opens sidebar
    if (touchStartX < 30 && dx > 80 && dy < 50) {
      sidebar.setOpen(true);
    }
  }
</script>

<svelte:window on:touchstart={onTouchStart} on:touchend={onTouchEnd} />
```

### Swipe Between Categories (POS)

Swipe left/right on the menu grid to cycle through categories:

```svelte
<div ontouchstart={onMenuTouchStart} ontouchend={onMenuTouchEnd}>
  <!-- Menu grid -->
</div>

<script>
  function onMenuTouchEnd(e: TouchEvent) {
    const dx = e.changedTouches[0].clientX - menuTouchStartX;
    if (Math.abs(dx) > 100) {
      if (dx < 0) nextCategory();   // Swipe left → next
      else previousCategory();       // Swipe right → previous
    }
  }
</script>
```

### Pull-to-Refresh (Orders Page)

Standard mobile pattern for refreshing order lists:

```svelte
<!-- Pull-to-refresh wrapper -->
<div class="overflow-y-auto" ontouchstart={onPullStart} ontouchmove={onPullMove} ontouchend={onPullEnd}>
  {#if pulling}
    <div class="flex items-center justify-center py-4 text-muted-foreground">
      <Loader2 class="h-5 w-5 animate-spin" />
      <span class="ml-2 text-sm">Refreshing...</span>
    </div>
  {/if}
  <slot />
</div>
```

---

## Responsive Data Tables

Tables on management pages (orders, inventory, team, expenses) need mobile handling.

### Pattern: Table on Desktop, Card List on Mobile

```svelte
<!-- ResponsiveTable.svelte -->
{#if isMobile.current}
  <!-- Card view -->
  <div class="flex flex-col gap-2 p-2">
    {#each rows as row}
      <a href={row.href} class="block p-3 rounded-lg border bg-card">
        <div class="flex items-center justify-between">
          <span class="font-medium">{row.primary}</span>
          <Badge variant={row.statusVariant}>{row.status}</Badge>
        </div>
        <div class="flex items-center justify-between mt-1 text-sm text-muted-foreground">
          <span>{row.secondary}</span>
          <span class="font-medium text-foreground">{row.amount}</span>
        </div>
      </a>
    {/each}
  </div>
{:else}
  <!-- Standard table -->
  <Table.Root>
    ...
  </Table.Root>
{/if}
```

### Example: Orders Table → Cards

```
Desktop table:
┌──────────┬──────────┬────────┬──────────┬────────┐
│ Order #  │ Customer │ Items  │ Total    │ Status │
├──────────┼──────────┼────────┼──────────┼────────┤
│ #1042    │ John D.  │ 4      │ ₹1,250   │ Ready  │
│ #1041    │ Walk-in  │ 2      │ ₹450     │ Prep   │
└──────────┴──────────┴────────┴──────────┴────────┘

Mobile cards:
┌─────────────────────────────────────┐
│ #1042                     🟢 Ready  │
│ John D. · 4 items           ₹1,250 │
├─────────────────────────────────────┤
│ #1041                   🟡 Preparing│
│ Walk-in · 2 items             ₹450 │
└─────────────────────────────────────┘
```

---

## Breakpoint Strategy

No changes to existing breakpoints — just documenting the intended behavior at each level.

| Breakpoint | Width | Navigation | POS Layout | Tables |
|------------|-------|------------|------------|--------|
| **xs** | 0–639px | Bottom nav + hamburger drawer | Single column, horizontal cards, bottom cart drawer | Card list |
| **sm** | 640–767px | Bottom nav + hamburger drawer | 2-column grid, bottom cart drawer | Card list |
| **md** | 768–1023px | Collapsible sidebar (overlay) | 3-column grid, bottom cart drawer | Table (hide some cols) |
| **lg** | 1024–1279px | Fixed sidebar | 2-col grid + right order panel | Full table |
| **xl** | 1280–1535px | Fixed sidebar | 3-col grid + right order panel | Full table |
| **2xl** | 1536px+ | Fixed sidebar | 4-col grid + right order panel | Full table |

### Safe Area Handling

For notched phones and home indicator bars:

```css
/* Bottom nav respects safe area */
.bottom-nav {
  padding-bottom: env(safe-area-inset-bottom);
}

/* Main content doesn't get hidden behind bottom nav */
.main-content-mobile {
  padding-bottom: calc(64px + env(safe-area-inset-bottom));
}
```

---

## Implementation Plan

### Phase 1: Bottom Navigation (2–3 days)

- [ ] Create `BottomNav.svelte` component
- [ ] Create `BottomNavItem.svelte` with badge support
- [ ] Create `MoreDrawer.svelte` (Sheet with full nav menu)
- [ ] Define nav items per role (staff vs manager vs owner)
- [ ] Integrate into `(protected)/[business]/[slug]/+layout.svelte`
- [ ] Add `pb-20 md:pb-0` to main content area
- [ ] Test on iOS Safari, Android Chrome, PWA standalone

### Phase 2: POS Refinements (1–2 days)

- [ ] Make category tabs sticky on mobile
- [ ] Add floating cart FAB when drawer is closed
- [ ] Increase touch target sizes on mobile (min 44px)
- [ ] Add swipe-to-cycle-category gesture on menu grid

### Phase 3: Data Tables (1–2 days)

- [ ] Create `ResponsiveTable.svelte` wrapper component
- [ ] Convert orders table to card view on mobile
- [ ] Convert inventory table to card view on mobile
- [ ] Convert team table to card view on mobile
- [ ] Convert expenses table to card view on mobile

### Phase 4: Gestures & Polish (1–2 days)

- [ ] Add swipe-from-edge to open sidebar
- [ ] Add `MobilePageHeader.svelte` with back button
- [ ] Add pull-to-refresh on order/table list pages
- [ ] Test landscape orientation on tablets
- [ ] Audit all pages for touch target compliance (44px minimum)

---

### Files to Create

| File | Purpose |
|------|---------|
| `src/lib/components/global/BottomNav.svelte` | Bottom navigation bar |
| `src/lib/components/global/BottomNavItem.svelte` | Individual nav tab |
| `src/lib/components/global/MoreDrawer.svelte` | "More" menu drawer |
| `src/lib/components/global/MobilePageHeader.svelte` | Back button header |
| `src/lib/components/global/ResponsiveTable.svelte` | Table/card switcher |
| `src/lib/components/pos/FloatingCartButton.svelte` | Cart FAB for mobile POS |

### Files to Modify

| File | Change |
|------|--------|
| `src/routes/(protected)/[business]/[slug]/+layout.svelte` | Add BottomNav, adjust padding |
| `src/routes/(protected)/[business]/[slug]/pos/new-order/+page.svelte` | Sticky categories, floating cart |
| `src/lib/constants/sidebar-data.ts` | Export bottom nav item configs per role |
| `src/app.css` | Safe area insets, touch target utilities |

---

*This design builds on the existing responsive foundation (sidebar Sheet, POS drawer, mobile detection hook) rather than replacing it. The bottom nav is additive — it provides thumb-reachable shortcuts while the hamburger drawer retains full navigation.*
