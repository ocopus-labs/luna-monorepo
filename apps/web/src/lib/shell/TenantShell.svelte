<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { BusinessContext, BusinessSummary } from '@ocopus/client-core';
  import { Badge, BottomNav } from '@ocopus/ui';
  import { goto, pushState } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { navIcon } from '$lib/nav/icons';
  import { activeNavHref, type ShellNav } from '$lib/nav/tenant-nav';
  import type { PlanBanner } from '$lib/tenant/shell-data';
  import BillingBanner from '$lib/billing/BillingBanner.svelte';
  import Brand from './Brand.svelte';
  import BusinessSwitcher from './BusinessSwitcher.svelte';
  import MoreSheet from './MoreSheet.svelte';
  import NavGroups from './NavGroups.svelte';
  import ShellPlanes from './ShellPlanes.svelte';
  import UserMenu from './UserMenu.svelte';
  import DeletionBanner from '$lib/account/DeletionBanner.svelte';
  import ClockControl from '$lib/team/ClockControl.svelte';
  import type { ClockAccess } from '$lib/team/access';
  import { effectiveDeletion, type PendingDeletion } from '$lib/account/deletion.svelte';

  /**
   * The tenant app shell (PRD 00 §3–4; design refs R01, R05, R06, R14). Same
   * planes as the account shell (`ShellPlanes`): the rail holds the wordmark
   * with the owner's plan badge, the business switcher, the capability-
   * filtered nav and the user menu; the page is the second plane. Below `md`
   * the rail becomes a bottom nav of at most three slots plus More, and More
   * opens the identity, the switcher and the full nav in a sheet.
   *
   * The business's palette is applied to `<html>` by the server on the first
   * paint and kept in step on client navigation (root layout), so everything
   * inside a business wears the owner's colours (FND-FR-120).
   */
  interface Props {
    context: BusinessContext;
    businesses: readonly BusinessSummary[] | null;
    nav: ShellNav;
    user: { name: string; email: string; image?: string | null };
    roleLabel: string;
    planBadge: string | null;
    /** pa24: this business's plan banner, if its plan needs attention. */
    planBanner: PlanBanner | null;
    /** A pending account deletion (AUTH-FR-27). */
    deletion?: PendingDeletion | null;
    /** The time clock (team-brief §6.1); absent with `team` off. */
    clock?: ClockAccess | null;
    children: Snippet;
  }

  let {
    context,
    businesses,
    nav,
    user,
    roleLabel,
    planBadge,
    planBanner,
    deletion = null,
    clock = null,
    children,
  }: Props = $props();
  const pendingDeletion = $derived(effectiveDeletion(deletion));
  // The billing page says it in full; the banner would repeat it.
  const showPlanBanner = $derived(!page.url.pathname.endsWith('/settings/billing'));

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
  // Till mode (pos-redesign-brief §3): a work surface asks for the whole
  // screen through its load data. No rail, bottom nav, planes or padding;
  // the till brings its own rail and its own way to the app nav.
  const till = $derived(page.data.shellFocus === true);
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

{#snippet banners()}
  {#if pendingDeletion}<DeletionBanner deletion={pendingDeletion} />{/if}
  {#if showPlanBanner && planBanner}<BillingBanner
      banner={planBanner.banner}
      href={planBanner.href}
    />{/if}
{/snippet}

{#snippet plan()}
  {#if planBadge}
    <span data-rail-text
      ><Badge tone="primary" aria-label="Plan: {planBadge}">{planBadge}</Badge></span
    >
  {/if}
{/snippet}

{#if till}
  <main id="main" tabindex="-1" data-till class="h-dvh overflow-hidden bg-background outline-none">
    {@render children()}
  </main>
{:else}
  <ShellPlanes
    contentClass="max-w-6xl"
    banner={pendingDeletion || (showPlanBanner && planBanner) ? banners : undefined}
    rail={page.data.shellRail === 'compact' ? 'compact' : 'full'}
  >
    {#snippet railHeader()}
      <div class="flex flex-col gap-4">
        <div class="flex items-center justify-between gap-2 px-3 pt-2" data-rail-item>
          <a href="/dashboard" class="-m-1 rounded-lg p-1" aria-label="{appName}, all businesses">
            <Brand name={appName} />
          </a>
          {@render plan()}
        </div>
        <BusinessSwitcher current={business} {roleLabel} {businesses} side="bottom" />
        {#if clock?.enabled}
          {#key context.business.id}
            <ClockControl
              businessId={context.business.id}
              timezone={context.business.timezone}
              access={clock}
              showRecent={clock.history}
              variant="rail"
              class="px-1"
            />
          {/key}
        {/if}
      </div>
    {/snippet}
    {#snippet railNav()}
      <NavGroups groups={nav.groups} activeHref={currentHref} label="Main" />
    {/snippet}
    {#snippet railFooter()}
      <div class="border-t border-sidebar-border pt-2">
        <UserMenu {user} wide />
      </div>
    {/snippet}
    {#snippet mobileHeader()}
      <div class="flex min-w-0 items-center gap-2.5">
        <span
          class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground"
          aria-hidden="true">{business.name.charAt(0)}</span
        >
        <span class="truncate font-semibold text-foreground">{business.name}</span>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        {#if clock?.enabled}
          {#key context.business.id}
            <ClockControl
              businessId={context.business.id}
              timezone={context.business.timezone}
              access={clock}
              showRecent={clock.history}
              variant="bar"
            />
          {/key}
        {/if}
        <span class="max-sm:hidden">{@render plan()}</span>
        <UserMenu {user} {roleLabel} />
      </div>
    {/snippet}
    {@render children()}
  </ShellPlanes>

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
{/if}
