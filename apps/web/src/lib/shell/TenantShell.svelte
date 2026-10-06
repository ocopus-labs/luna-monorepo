<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { BusinessContext, BusinessSummary } from '@ocopus/client-core';
  import { Badge, BottomNav, IconButton } from '@ocopus/ui';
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
  import ShellPlanes from './ShellPlanes.svelte';
  import UserMenu from './UserMenu.svelte';
  import DeletionBanner from '$lib/account/DeletionBanner.svelte';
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
  let headerMenuButton = $state<HTMLButtonElement | null>(null);
  // A work surface (the POS) asks for the whole plane through its load data.
  const focus = $derived(page.data.shellFocus === true);

  function setMoreOpen(open: boolean) {
    if (open && !moreOpen) pushState('', { sheet: 'more' });
    else if (!open && moreOpen) history.back();
  }

  async function navigateFromMore(href: string) {
    // Replace the sheet's history entry so Back doesn't reopen it.
    await goto(href, { replaceState: true, state: {} });
  }
</script>

{#snippet deletionBanner()}
  {#if pendingDeletion}<DeletionBanner deletion={pendingDeletion} />{/if}
{/snippet}

{#snippet plan()}
  {#if planBadge}
    <Badge tone="primary" aria-label="Plan: {planBadge}">{planBadge}</Badge>
  {/if}
{/snippet}

<ShellPlanes contentClass="max-w-6xl" {focus} banner={pendingDeletion ? deletionBanner : undefined}>
  {#snippet railHeader()}
    <div class="flex flex-col gap-4">
      <div class="flex items-center justify-between gap-2 px-3 pt-2">
        <a href="/dashboard" class="-m-1 rounded-lg p-1" aria-label="{appName}, all businesses">
          <Brand name={appName} />
        </a>
        {@render plan()}
      </div>
      <BusinessSwitcher current={business} {roleLabel} {businesses} side="bottom" />
    </div>
  {/snippet}
  {#snippet railNav()}
    <NavGroups groups={nav.groups} activeHref={currentHref} label="Main" />
  {/snippet}
  {#snippet railFooter()}
    {#if planNotice}<PlanCard notice={planNotice} />{/if}
    <div class="border-t border-sidebar-border pt-2">
      <UserMenu {user} wide />
    </div>
  {/snippet}
  {#snippet mobileHeader()}
    <div class="flex min-w-0 items-center gap-2.5">
      {#if focus}
        <!-- Tablets in a work surface have no rail and no bottom nav: the
             full nav opens from here (phones keep the bottom nav's More). -->
        <IconButton
          label="Open navigation"
          icon="drag"
          class="-ml-2 hidden md:inline-flex"
          bind:ref={headerMenuButton}
          aria-expanded={moreOpen}
          onclick={() => setMoreOpen(true)}
        />
      {/if}
      <span
        class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground"
        aria-hidden="true">{business.name.charAt(0)}</span
      >
      <span class="truncate font-semibold text-foreground">{business.name}</span>
    </div>
    <div class="flex shrink-0 items-center gap-2">
      {@render plan()}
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
  returnFocusTo={focus && headerMenuButton?.offsetParent ? headerMenuButton : moreButton}
  {user}
  {roleLabel}
  {business}
  {businesses}
  groups={nav.groups}
  activeHref={currentHref}
/>
