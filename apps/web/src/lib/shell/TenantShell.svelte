<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { BusinessContext, BusinessSummary } from '@ocopus/client-core';
  import { Badge, BottomNav, Sidebar } from '@ocopus/ui';
  import { goto, pushState } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { navIcon } from '$lib/nav/icons';
  import { activeNavHref, type ShellNav } from '$lib/nav/tenant-nav';
  import type { PlanNotice } from '$lib/tenant/shell-data';
  import Brand from './Brand.svelte';
  import BusinessSwitcher from './BusinessSwitcher.svelte';
  import MoreSheet from './MoreSheet.svelte';
  import NavGroups from './NavGroups.svelte';
  import PlanCard from './PlanCard.svelte';
  import UserMenu from './UserMenu.svelte';
  import DeletionBanner from '$lib/account/DeletionBanner.svelte';
  import { effectiveDeletion, type PendingDeletion } from '$lib/account/deletion.svelte';

  /**
   * The tenant app shell (PRD 00; design refs R01, R05, R06, R14): grouped
   * sidebar with the business switcher in its footer on md+, a top bar, and
   * below md a bottom nav of at most three slots plus More.
   */
  interface Props {
    context: BusinessContext;
    businesses: readonly BusinessSummary[] | null;
    nav: ShellNav;
    user: { name: string; email: string };
    roleLabel: string;
    planBadge: string | null;
    planNotice: PlanNotice | null;
    /** A pending account deletion (AUTH-FR-27). */
    deletion?: PendingDeletion | null;
    children: Snippet;
  }

  let {
    context,
    businesses,
    nav,
    user,
    roleLabel,
    planBadge,
    planNotice,
    deletion = null,
    children,
  }: Props = $props();
  const pendingDeletion = $derived(effectiveDeletion(deletion));

  const appName = publicEnv().PUBLIC_APP_NAME;
  const business = $derived({ id: context.business.id, name: context.business.name });
  const currentHref = $derived(activeNavHref(nav, page.url.pathname));
  const bottomItems = $derived(
    nav.bottom.map((item) => ({
      href: item.href,
      label: item.label,
      icon: navIcon(item.icon),
      active: item.href === currentHref,
    })),
  );

  // The More sheet is a shallow-routing state, so the back gesture closes it
  // (FND-FR-119) instead of leaving the page.
  const moreOpen = $derived(page.state.sheet === 'more');
  let moreButton = $state<HTMLButtonElement | null>(null);

  function setMoreOpen(open: boolean) {
    if (open && !moreOpen) pushState('', { sheet: 'more' });
    else if (!open && moreOpen) history.back();
  }

  async function navigateFromMore(href: string) {
    // Replace the sheet's history entry so Back doesn't reopen it.
    await goto(href, { replaceState: true, state: {} });
  }
</script>

<a
  href="#main"
  class="sr-only z-50 rounded-lg bg-primary px-4 py-3 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
>
  Skip to content
</a>

<div class="flex min-h-dvh bg-background">
  <Sidebar.Root>
    {#snippet header()}<Brand name={appName} />{/snippet}
    <NavGroups groups={nav.groups} activeHref={currentHref} label="Main" />
    {#snippet footer()}
      <div class="flex flex-col gap-3">
        {#if planNotice}<PlanCard notice={planNotice} />{/if}
        <BusinessSwitcher current={business} {roleLabel} {businesses} />
      </div>
    {/snippet}
  </Sidebar.Root>

  <div class="flex min-w-0 flex-1 flex-col">
    <header
      class="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur md:px-8"
    >
      <span class="min-w-0 truncate font-semibold text-foreground md:hidden">{business.name}</span>
      <div class="ml-auto flex items-center gap-2">
        {#if planBadge}
          <Badge tone="primary" aria-label="Plan: {planBadge}">{planBadge}</Badge>
        {/if}
        <UserMenu {user} {roleLabel} />
      </div>
    </header>

    {#if pendingDeletion}<DeletionBanner deletion={pendingDeletion} />{/if}
    <main id="main" tabindex="-1" class="flex-1 px-4 pt-6 pb-32 outline-none md:px-8 md:pb-10">
      {@render children()}
    </main>
  </div>
</div>

<BottomNav
  items={bottomItems}
  moreActive={moreOpen || (currentHref !== null && !bottomItems.some((i) => i.active))}
  moreExpanded={moreOpen}
  bind:moreRef={moreButton}
  onMore={() => setMoreOpen(true)}
/>

<MoreSheet
  open={moreOpen}
  onOpenChange={setMoreOpen}
  onNavigate={navigateFromMore}
  returnFocusTo={moreButton}
  {user}
  {roleLabel}
  {business}
  {businesses}
  groups={nav.groups}
  activeHref={currentHref}
/>
