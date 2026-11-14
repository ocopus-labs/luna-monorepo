<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { BrandSummary } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { BottomNav, Sheet, Sidebar, type IconName } from '@ocopus/ui';
  import { goto, pushState } from '$app/navigation';
  import { page } from '$app/state';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import ShellPlanes from '$lib/shell/ShellPlanes.svelte';
  import UserMenu from '$lib/shell/UserMenu.svelte';
  import BrandSwitcher from './BrandSwitcher.svelte';
  import { roleLabel } from './format';

  /**
   * The Brand HQ shell (franchise-plan §5, RX-38): the same planes as the
   * account and tenant shells, with the brand in the rail's switcher, the HQ
   * nav (Today · Outlets · Compare · Catalog (RX-40) · Promotions (RX-22) · Stock · Replenish (RX-47) · Team ·
   * Transfers · Purchasing (RX-43) · P&L (RX-44) · Activity · Settings). Each report and admin page shows the coverage
   * line under its title (Settings doesn't: deleting is never gated).
   * Below `md` the bottom bar holds Today · Outlets · Compare and More opens
   * the brand switcher and the rest of the nav.
   */
  interface Props {
    brand: BrandSummary;
    brands: readonly BrandSummary[] | null;
    user: { name: string; email: string; image?: string | null };
    children: Snippet;
  }

  let { brand, brands, user, children }: Props = $props();

  interface NavItem {
    id: string;
    href: string;
    label: string;
    icon: IconName;
  }
  const base = $derived(`/franchise/${encodeURIComponent(brand.slug)}`);
  const nav = $derived<NavItem[]>([
    { id: 'today', href: base, label: m.hq_nav_today(), icon: 'dashboard' },
    { id: 'outlets', href: `${base}/outlets`, label: m.hq_nav_outlets(), icon: 'store' },
    { id: 'compare', href: `${base}/compare`, label: m.hq_nav_compare(), icon: 'analytics' },
    { id: 'catalog', href: `${base}/catalog`, label: m.hq_nav_catalog(), icon: 'menu' },
    // RX-22: the brand's schemes and the offers report.
    { id: 'promotions', href: `${base}/promotions`, label: m.hq_nav_promotions(), icon: 'tag' },
    { id: 'stock', href: `${base}/stock`, label: m.hq_nav_stock(), icon: 'inventory' },
    {
      id: 'replenish',
      href: `${base}/replenish`,
      label: m.hq_nav_replenish(),
      icon: 'cart',
    },
    // RX-43: transfers across the brand's outlets, and buying per outlet.
    { id: 'transfers', href: `${base}/transfers`, label: m.hq_nav_transfers(), icon: 'transfer' },
    {
      id: 'purchasing',
      href: `${base}/purchasing`,
      label: m.hq_nav_purchasing(),
      icon: 'receipts',
    },
    // RX-51: the brand's supplier master.
    { id: 'suppliers', href: `${base}/suppliers`, label: m.hq_nav_suppliers(), icon: 'delivery' },
    // RX-44: profit and loss from the outlets' books.
    { id: 'pnl', href: `${base}/pnl`, label: m.hq_nav_pnl(), icon: 'books' },
    // RX-45: the balance sheet from the outlets' books.
    { id: 'balance-sheet', href: `${base}/balance-sheet`, label: m.hq_nav_bs(), icon: 'reports' },
    { id: 'team', href: `${base}/team`, label: m.hq_nav_team(), icon: 'team' },
    { id: 'activity', href: `${base}/activity`, label: m.hq_nav_activity(), icon: 'history' },
    { id: 'settings', href: `${base}/settings`, label: m.hq_nav_settings(), icon: 'settings' },
  ]);
  /** The bottom bar's three slots; the rest live behind More. */
  const BOTTOM_SLOTS = 3;
  const active = $derived(
    [...nav]
      .reverse()
      .find((i) => page.url.pathname === i.href || page.url.pathname.startsWith(`${i.href}/`))
      ?.href ?? null,
  );
  const role = $derived(roleLabel(brand.role));
  const current = $derived({
    id: brand.id,
    name: brand.name,
    logo: brand.logo,
    slug: brand.slug,
    role: brand.role,
  });

  const moreOpen = $derived(page.state.sheet === 'hq-more');
  let moreButton = $state<HTMLButtonElement | null>(null);
  function setMoreOpen(open: boolean) {
    if (open && !moreOpen) pushState('', { sheet: 'hq-more' });
    else if (!open && moreOpen) history.back();
  }
  async function navigateFromMore(event: MouseEvent) {
    const anchor = (event.currentTarget as HTMLElement | null)?.closest('a');
    if (!anchor || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    await goto(anchor.getAttribute('href') ?? base, { replaceState: true, state: {} });
  }
</script>

{#snippet navList(onclick?: (event: MouseEvent) => void)}
  <Sidebar.Nav label={m.hq_nav_label()}>
    <Sidebar.Group>
      {#each nav as item (item.id)}
        <Sidebar.Item
          href={item.href}
          label={item.label}
          icon={item.icon}
          active={item.href === active}
          {onclick}
        />
      {/each}
    </Sidebar.Group>
  </Sidebar.Nav>
{/snippet}

<ShellPlanes contentClass="max-w-6xl">
  {#snippet railHeader()}
    <div class="pt-2">
      <BrandSwitcher {current} roleLabel={role} {brands} />
    </div>
  {/snippet}
  {#snippet railNav()}
    {@render navList()}
  {/snippet}
  {#snippet railFooter()}
    <div class="border-t border-sidebar-border pt-2">
      <UserMenu {user} wide />
    </div>
  {/snippet}
  {#snippet mobileHeader()}
    <div class="flex min-w-0 items-center gap-2.5">
      <BusinessMark name={brand.name} logo={brand.logo} size="sm" />
      <span class="truncate font-semibold text-foreground">{brand.name}</span>
    </div>
    <UserMenu {user} roleLabel={role} />
  {/snippet}

  <!-- Room for the bottom nav below md. -->
  <div class="flex flex-col gap-6 pb-28 md:pb-0">
    {@render children()}
  </div>
</ShellPlanes>

<BottomNav
  items={nav.slice(0, BOTTOM_SLOTS).map((i) => ({
    href: i.href,
    label: i.label,
    icon: i.icon,
    active: i.href === active,
  }))}
  moreExpanded={moreOpen}
  moreActive={moreOpen ||
    (active !== null && !nav.slice(0, BOTTOM_SLOTS).some((i) => i.href === active))}
  bind:moreRef={moreButton}
  onMore={() => setMoreOpen(true)}
/>

<Sheet.Root bind:open={() => moreOpen, setMoreOpen}>
  <Sheet.Content
    side="bottom"
    class="max-h-[calc(100dvh-0.5rem)] gap-5 px-3 pt-4 pb-6"
    onCloseAutoFocus={(event: Event) => {
      event.preventDefault();
      moreButton?.focus();
    }}
  >
    <Sheet.Header class="px-2 pr-12">
      <Sheet.Title>{user.name || user.email}</Sheet.Title>
      <Sheet.Description>{user.email} · {role}</Sheet.Description>
    </Sheet.Header>
    <BrandSwitcher {current} roleLabel={role} {brands} replaceState />
    {@render navList(navigateFromMore)}
  </Sheet.Content>
</Sheet.Root>
