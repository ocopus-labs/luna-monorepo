<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { Snippet } from 'svelte';
  import type { BusinessContext, BusinessSummary } from '@ocopus/client-core';
  import { fetchBrands, isManagerRole, queryKeys } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { offlineState } from '$lib/offline/status.svelte';
  import { BottomNav, IconButton } from '@ocopus/ui';
  import AssistantPanel from '$lib/assistant/AssistantPanel.svelte';
  import { assistantPanel, panelAllowedOn } from '$lib/assistant/panel.svelte';
  import { goto, pushState } from '$app/navigation';
  import { page } from '$app/state';
  import { navIcon } from '$lib/nav/icons';
  import { activeNavHref, type ShellNav } from '$lib/nav/tenant-nav';
  import { navItemLabel } from '$lib/i18n/labels';
  import { businessVertical } from '$lib/i18n/vertical';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { onMount, untrack } from 'svelte';
  import { idle } from '$lib/perf/idle';
  import { navCodeTargets, preloadNavCode } from '$lib/perf/preload-nav';
  import type { PlanBanner } from '$lib/tenant/shell-data';
  import BillingBanner from '$lib/billing/BillingBanner.svelte';
  import { browserStorage } from '@ocopus/client-core';
  import {
    readDismissedGrantBanners,
    rememberDismissedGrantBanner,
  } from '$lib/billing/grant-banner';
  import { browser } from '$app/environment';
  import BusinessMark from './BusinessMark.svelte';
  import BusinessSwitcher from './BusinessSwitcher.svelte';
  import MoreSheet from './MoreSheet.svelte';
  import NavGroups from './NavGroups.svelte';
  import PlatformNotice from './PlatformNotice.svelte';
  import ShellPlanes from './ShellPlanes.svelte';
  import UserMenu from './UserMenu.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import DeletionBanner from '$lib/account/DeletionBanner.svelte';
  import OfflineBanner from '$lib/offline/OfflineBanner.svelte';
  import ClockControl from '$lib/team/ClockControl.svelte';
  import type { ClockAccess } from '$lib/team/access';
  import { effectiveDeletion, type PendingDeletion } from '$lib/account/deletion.svelte';

  /**
   * The tenant app shell (PRD 00 §3–4; design refs R01, R05, R06, R14). Same
   * planes as the account shell (`ShellPlanes`): the rail is the business's
   * own (its logo and name in the switcher, no product wordmark or plan
   * badge; billing lives in Settings), the capability-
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
    /** pa24: this business's plan banner, if its plan needs attention. */
    planBanner: PlanBanner | null;
    /** A pending account deletion (AUTH-FR-27). */
    deletion?: PendingDeletion | null;
    /** The time clock (team-brief §6.1); absent with `team` off. */
    clock?: ClockAccess | null;
    /**
     * The assistant is open to this person here (capability map): the shell
     * mounts its docked panel, and the assistant entry opens it (§5.6, D17).
     */
    assistant?: boolean;
    /**
     * RE-11: the business has the Assistant turned off and this person may
     * turn it on, so the menu and More sheet point at Settings › Features.
     */
    assistantOff?: boolean;
    children: Snippet;
  }

  let {
    context,
    businesses,
    nav,
    user,
    roleLabel,
    planBanner,
    deletion = null,
    clock = null,
    assistant = false,
    assistantOff = false,
    children,
  }: Props = $props();
  const assistantHref = $derived(
    assistantOff
      ? `${tenantBase(context.business.type, context.business.slug)}/settings/features`
      : null,
  );

  // The launcher (D17): the assistant nav item, the mobile top-bar button and
  // the More sheet item open the panel instead of leaving the page. Never on
  // the till, the kitchen display, the hall board or the public display, and
  // never a floating bubble. A modified click still opens the full page.
  const panelHere = $derived(assistant && panelAllowedOn(page.url.pathname));
  function onNavItem(id: string, event: MouseEvent) {
    if (id !== 'assistant' || !panelHere) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    assistantPanel.toggle(event.currentTarget as HTMLElement | null);
  }
  function onMoreItem(id: string, event: MouseEvent) {
    if (id !== 'assistant' || !panelHere) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    setMoreOpen(false);
    assistantPanel.show(launcher);
  }
  let launcher = $state<HTMLButtonElement | null>(null);
  const pendingDeletion = $derived(effectiveDeletion(deletion));
  // The billing page says it in full; the banner would repeat it.
  const showPlanBanner = $derived(!page.url.pathname.endsWith('/settings/billing'));
  // Pricing v3 P3 follow-up (decision 2026-10-24): the owner may hide the
  // grant notice; per business and milestone, kept on this device.
  const bannerStorage = browser ? browserStorage() : null;
  let hiddenGrantBanners = $state(
    new Set<string>(bannerStorage ? readDismissedGrantBanners(bannerStorage) : []),
  );
  const planBannerHidden = $derived(
    !!planBanner?.dismissKey && hiddenGrantBanners.has(planBanner.dismissKey),
  );
  function hideGrantBanner() {
    const key = planBanner?.dismissKey;
    if (!key) return;
    hiddenGrantBanners = new Set(
      bannerStorage
        ? rememberDismissedGrantBanner(bannerStorage, key)
        : [...hiddenGrantBanners, key],
    );
  }

  // RX-38: the switcher's Brands group. Read after the shell is up (never
  // in the layout's critical path), only for MANAGER and above here (a
  // brand member is FRANCHISE_OWNER or MANAGER at its outlets; STAFF never
  // belong to an HQ), and not offline.
  const brandsQuery = createQuery(() => ({
    queryKey: queryKeys.account.brands(),
    queryFn: () => fetchBrands(browserStaffClient()),
    enabled: browser && isManagerRole(context.role) && !offlineState.active,
    staleTime: 5 * 60_000,
  }));
  // The list is the account's, cached across businesses: shown only where
  // the role here is MANAGER+ too.
  const brands = $derived(isManagerRole(context.role) ? (brandsQuery.data ?? null) : null);

  const business = $derived({
    id: context.business.id,
    name: context.business.name,
    logo: context.business.logo ?? null,
  });
  const currentHref = $derived(activeNavHref(nav, page.url.pathname));

  // Perf PR 4: the nav's screens' code, in the background once this one has
  // settled, so a first tap doesn't wait for its chunk (data still loads on tap).
  const queryClient = useQueryClient();
  $effect(() => {
    const targets = navCodeTargets(nav, untrack(() => currentHref) ?? '');
    let stopped = false;
    void preloadNavCode(targets, queryClient, () => stopped);
    return () => {
      stopped = true;
    };
  });
  const bottomItems = $derived(
    nav.bottom.map((item) => ({
      href: item.href,
      label: navItemLabel(item, businessVertical()),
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
  // A super admin's own session passes maintenance (D17); everyone else,
  // including a support session, is sent to /maintenance when it starts.
  const watchMaintenance = $derived(
    !(page.data.user?.role === 'super_admin' && !page.data.impersonatedBy),
  );
  let moreButton = $state<HTMLButtonElement | null>(null);

  // A cold start straight into the till (APK cold start): the parked shell
  // below mounts once the till has painted, at the next idle moment, instead
  // of being built (nav, switcher, clock, notices: about 40 % of the DOM)
  // before the till's first frame. Once mounted it stays, as before.
  let parkReady = $state(untrack(() => page.data.shellFocus !== true));
  onMount(() => {
    if (!parkReady) void idle(2_000).then(() => (parkReady = true));
  });
  $effect(() => {
    if (!till) parkReady = true;
  });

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
  <!-- A cold offline start of the app builds (READ-08): read only. -->
  <OfflineBanner />
  <PlatformNotice {watchMaintenance} display={!till} initial={page.data.maintenance ?? null} />
  {#if pendingDeletion}<DeletionBanner deletion={pendingDeletion} />{/if}
  {#if showPlanBanner && planBanner && !planBannerHidden}<BillingBanner
      banner={planBanner.banner}
      href={planBanner.href}
      ondismiss={planBanner.dismissKey ? hideGrantBanner : undefined}
    />{/if}
{/snippet}

{#if till}
  <!-- The till keeps the whole screen: no banner (the parked shell's notice
       still moves it to /maintenance when maintenance starts). -->
  <main id="main" tabindex="-1" data-till class="h-dvh overflow-hidden bg-background outline-none">
    {@render children()}
  </main>
{/if}
<!-- The shell stays mounted under the till, only hidden (perf PR 5, plan
     §2.1.7): crossing between the till, KDS or tables and the rest of the app
     used to remount it, and its notice, clock and switcher fetched again. -->
{#if parkReady}
  <div class={till ? 'hidden' : 'contents'} data-shell-parked={till ? '' : undefined}>
    <ShellPlanes
      parked={till}
      contentClass="max-w-6xl"
      banner={banners}
      rail={page.data.shellRail === 'compact' ? 'compact' : 'full'}
      flush={page.data.shellFlush === true}
      aside={panelHere ? assistantAside : undefined}
    >
      {#snippet railHeader()}
        <div class="flex flex-col gap-4 pt-2">
          <BusinessSwitcher current={business} {roleLabel} {businesses} {brands} side="bottom" />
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
        <NavGroups
          groups={nav.groups}
          activeHref={currentHref}
          label={m.shell_nav_main()}
          onItem={onNavItem}
        />
      {/snippet}
      {#snippet railFooter()}
        <div class="border-t border-sidebar-border pt-2">
          <UserMenu {user} wide {brands} {assistantHref} />
        </div>
      {/snippet}
      {#snippet mobileHeader()}
        <div class="flex min-w-0 items-center gap-2.5">
          <BusinessMark name={business.name} logo={business.logo} size="sm" />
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
          {#if panelHere}
            <IconButton
              bind:ref={launcher}
              label={m.nav_assistant()}
              icon="assistant"
              aria-expanded={assistantPanel.open}
              aria-haspopup="dialog"
              data-testid="assistant-launcher"
              onclick={() => assistantPanel.toggle(launcher)}
            />
          {/if}
          <UserMenu {user} {roleLabel} {brands} {assistantHref} />
        </div>
      {/snippet}
      {#if !till}{@render children()}{/if}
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
      {brands}
      groups={nav.groups}
      activeHref={currentHref}
      onItem={onMoreItem}
      {assistantHref}
    />
  </div>
{/if}

{#snippet assistantAside()}
  <AssistantPanel />
{/snippet}
