<script lang="ts">
  import { accountDate } from '$lib/account/time.svelte';
  import type { Snippet } from 'svelte';
  import { fetchPreferences, fetchSubscription, queryKeys } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { BottomNav, Sheet, Sidebar } from '@ocopus/ui';
  import { goto, pushState } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import Brand from '$lib/shell/Brand.svelte';
  import PlanCard from '$lib/shell/PlanCard.svelte';
  import UserMenu from '$lib/shell/UserMenu.svelte';
  import type { PlanNotice } from '$lib/tenant/shell-data';
  import DeletionBanner from './DeletionBanner.svelte';
  import { effectiveDeletion, type PendingDeletion } from './deletion.svelte';
  import { ACCOUNT_NAV, activeAccountHref, bottomNavItems } from './nav';
  import { setAccountDateStyle } from './time.svelte';

  /**
   * The account shell (`/dashboard/*`): the user's own space, outside any
   * business. It inherits the setup wizard's planes (design brief §5b): the
   * nav rail and the page are separate surfaces on the tinted canvas. Below
   * `md` the rail becomes a bottom nav of three slots plus More, and More
   * opens the full list in a sheet (FND-FR-118/119).
   */
  interface Props {
    user: { name: string; email: string; image?: string | null };
    deletion: PendingDeletion | null;
    children: Snippet;
  }

  let { user, deletion, children }: Props = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;

  const activeHref = $derived(activeAccountHref(page.url.pathname));
  const bottom = $derived(
    bottomNavItems().map((item) => ({
      href: item.href,
      label: item.short ?? item.label,
      icon: item.icon,
      active: item.href === activeHref,
    })),
  );
  const pending = $derived(effectiveDeletion(deletion));
  const onBilling = $derived(activeHref === '/dashboard/billing');
  const onPrivacy = $derived(activeHref === '/dashboard/privacy');

  // The plan card in the rail (BIL-FR-15): only when the plan needs
  // attention, and not on the billing page, which says it in full.
  const subscription = createQuery(() => ({
    queryKey: queryKeys.account.subscription(),
    queryFn: () => fetchSubscription(browserStaffClient()),
    staleTime: 30_000,
  }));
  const planNotice = $derived.by((): PlanNotice | null => {
    const me = subscription.data;
    if (!me || onBilling) return null;
    if (me.status === 'past_due') {
      return {
        tone: 'destructive',
        title: 'Payment failed',
        body: 'Update your payment method to keep your plan.',
      };
    }
    if (me.cancelAtPeriodEnd && me.currentPeriodEnd) {
      return {
        tone: 'warning',
        title: `${me.plan.name} ends on ${accountDate(me.currentPeriodEnd)}`,
        body: 'You move to Free then, unless you keep your plan.',
      };
    }
    return null;
  });

  // The user's time zone and formats for every date in the account area (BE-36).
  const preferences = createQuery(() => ({
    queryKey: queryKeys.account.preferences(),
    queryFn: () => fetchPreferences(browserStaffClient()),
    staleTime: 60_000,
  }));
  $effect(() => {
    const display = preferences.data?.display;
    if (display) {
      setAccountDateStyle({
        timeZone: display.timezone,
        dateFormat: display.dateFormat,
        timeFormat: display.timeFormat,
      });
    }
  });

  const moreOpen = $derived(page.state.sheet === 'more');
  let moreButton = $state<HTMLButtonElement | null>(null);

  function setMoreOpen(open: boolean) {
    if (open && !moreOpen) pushState('', { sheet: 'more' });
    else if (!open && moreOpen) history.back();
  }

  function navigateFromMore(event: MouseEvent) {
    const anchor = (event.currentTarget as HTMLElement | null)?.closest('a');
    if (!anchor || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    void goto(anchor.getAttribute('href') ?? '/dashboard', { replaceState: true, state: {} });
  }
</script>

{#snippet nav(label: string, onclick?: (event: MouseEvent) => void)}
  <Sidebar.Nav {label}>
    {#each ACCOUNT_NAV as group (group.id)}
      <Sidebar.Group label={group.label ?? undefined}>
        {#each group.items as item (item.href)}
          <Sidebar.Item
            href={item.href}
            label={item.label}
            icon={item.icon}
            active={item.href === activeHref}
            {onclick}
          />
        {/each}
      </Sidebar.Group>
    {/each}
  </Sidebar.Nav>
{/snippet}

<a
  href="#main"
  class="sr-only z-50 rounded-lg bg-primary px-4 py-3 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
>
  Skip to content
</a>

<div class="min-h-dvh bg-canvas sm:p-3 md:flex md:items-start md:gap-3">
  <aside
    class="sticky top-3 hidden h-[calc(100dvh-1.5rem)] w-60 shrink-0 flex-col gap-6 rounded-[1.25rem] bg-sidebar p-3 text-sidebar-foreground md:flex lg:w-64"
  >
    <a
      href="/dashboard"
      class="-m-1 self-start rounded-lg p-1 px-3 pt-2"
      aria-label="{appName}, all businesses"
    >
      <Brand name={appName} />
    </a>
    <div class="min-h-0 flex-1 overflow-y-auto">{@render nav('Account')}</div>
    <div class="flex flex-col gap-3">
      {#if planNotice}<PlanCard notice={planNotice} />{/if}
      <div class="border-t border-sidebar-border pt-2">
        <UserMenu {user} wide />
      </div>
    </div>
  </aside>

  <div
    class="flex min-h-dvh min-w-0 flex-1 flex-col bg-background sm:min-h-[calc(100dvh-1.5rem)] sm:rounded-[1.25rem] sm:shadow-xs"
  >
    <header class="flex h-16 shrink-0 items-center justify-between border-b px-4 sm:px-6 md:hidden">
      <a href="/dashboard" class="-m-1 rounded-lg p-1" aria-label="{appName}, all businesses">
        <Brand name={appName} />
      </a>
      <UserMenu {user} />
    </header>
    {#if pending && !onPrivacy}
      <div class="overflow-hidden sm:rounded-t-[1.25rem]">
        <DeletionBanner deletion={pending} />
      </div>
    {/if}
    <main
      id="main"
      tabindex="-1"
      class="flex w-full min-w-0 flex-1 flex-col px-4 pt-8 pb-32 outline-none sm:px-8 md:pb-14 lg:px-12 lg:pt-12"
    >
      <!-- The one content column for every account page: titles and content
           line up across tabs (pages don't set their own width). -->
      <div class="mx-auto flex w-full max-w-4xl min-w-0 flex-1 flex-col">
        {@render children()}
      </div>
    </main>
  </div>
</div>

<BottomNav
  label="Account"
  items={bottom}
  moreActive={moreOpen || (activeHref !== null && !bottom.some((i) => i.active))}
  moreExpanded={moreOpen}
  bind:moreRef={moreButton}
  onMore={() => setMoreOpen(true)}
/>

<Sheet.Root bind:open={() => moreOpen, setMoreOpen}>
  <Sheet.Content
    side="bottom"
    class="gap-5 px-3 pt-4"
    onCloseAutoFocus={(event: Event) => {
      event.preventDefault();
      moreButton?.focus();
    }}
  >
    <Sheet.Header class="px-2 pr-12">
      <Sheet.Title>{user.name || user.email}</Sheet.Title>
      <Sheet.Description>{user.email}</Sheet.Description>
    </Sheet.Header>
    <div class="min-h-0 overflow-y-auto pb-4">
      {@render nav('Account, all pages', navigateFromMore)}
    </div>
  </Sheet.Content>
</Sheet.Root>
