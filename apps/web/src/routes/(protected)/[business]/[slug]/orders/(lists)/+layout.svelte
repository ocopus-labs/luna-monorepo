<script lang="ts">
  import {
    ApiError,
    dateKey,
    fetchOrderByNumber,
    formatDateKey,
    timeZoneLabel,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { POLL_INTERVALS, getFeatureLabel } from '@ocopus/domain/browser';
  import { ConnectionIndicator, Icon, Input, PageHeader, PageTabs, cn } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { ordersPage } from '$lib/orders/access';
  import { useOrdersLive } from '$lib/orders/live.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import KitchenEntry from '$lib/orders/KitchenEntry.svelte';
  import InstallHint from '$lib/pwa/InstallHint.svelte';
  import {
    activeQuery,
    countsQuery,
    openOrders,
    refreshLive,
    setWorkspace,
  } from '$lib/orders/workspace';
  import { browserStaffClient } from '$lib/session/staff';
  import type { LayoutProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { navItemLabel } from '$lib/i18n/labels';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The Orders workspace (orders-kds-brief §3): one header, the route tabs
   * with true counts, the live indicator and jump-to-order. The tabs keep
   * their PRD URLs. The layout holds the business's orders room so every tab
   * is live (ORD-FR-17) and shares its state through context.
   */
  let { data, children }: LayoutProps = $props();
  const orders = $derived(ordersPage(data)!);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const label = $derived(
    navItemLabel(
      {
        id: 'orders',
        label:
          data.outcome === 'ok' && data.context
            ? getFeatureLabel('orders', data.context.business.type)
            : 'Orders',
      },
      businessVertical(),
    ),
  );

  const live = useOrdersLive(
    () => orders?.businessId ?? null,
    (batch) => void (orders && refreshLive(queryClient, orders.businessId, batch)),
  );
  // OFF-04b: offline is one state; the socket's own word doesn't override it.
  const indicator = $derived(offlineState.active ? 'offline' : live.indicator);
  const workspace = {
    get page() {
      return orders;
    },
    client,
    live,
  };
  setWorkspace(workspace);

  const active = createQuery(() => activeQuery(workspace));
  // The tab counts come from `orders/counts`, the key the nav badge shares.
  const counts = createQuery(() => ({
    ...countsQuery(client, orders.businessId),
    refetchInterval: () => live.poll(POLL_INTERVALS.lists),
  }));
  const base = $derived(`${orders.tenant}/orders`);
  const path = $derived(page.url.pathname.replace(/\/+$/, ''));
  const tabList = $derived([
    { href: base, label: m.orders_tab_overview(), current: path === base },
    {
      href: `${base}/pending`,
      label: m.orders_tab_open(),
      count: active.data ? openOrders(active.data).length : null,
      current: path === `${base}/pending`,
    },
    // UI-4d: Approval only where orders can wait for an accept (QR/online),
    // or something is waiting anyway; the route stays reachable.
    ...(orders.guestOrdering ||
    (counts.data?.pendingApproval ?? 0) > 0 ||
    path === `${base}/pending-approval`
      ? [
          {
            href: `${base}/pending-approval`,
            label: m.orders_tab_approval(),
            count: counts.data?.pendingApproval ?? null,
            attention: true,
            current: path === `${base}/pending-approval`,
          },
        ]
      : []),
    { href: `${base}/history`, label: m.orders_tab_history(), current: path === `${base}/history` },
    {
      href: `${base}/completed`,
      label: m.orders_tab_completed(),
      current: path === `${base}/completed`,
    },
    // RX-70: estimates / quotations (`estimates` on).
    ...(orders.access.estimatesRead
      ? [
          {
            href: `${base}/estimates`,
            label: m.orders_tab_estimates(),
            current: path === `${base}/estimates`,
          },
        ]
      : []),
    // ORD-4/5: returns and exchanges (MANAGER+).
    ...(orders.access.returnsRead
      ? [
          {
            href: `${base}/returns`,
            label: m.orders_tab_returns(),
            current: path === `${base}/returns`,
          },
        ]
      : []),
    // OFF-04: orders the tills took offline that need a manager's look.
    // UI-4d: shown while something waits there (or it is open), not as "0".
    ...(orders.access.offlineReview &&
    ((counts.data?.offlineReview ?? 0) > 0 || path === `${base}/offline-review`)
      ? [
          {
            href: `${base}/offline-review`,
            label: m.orders_tab_offline_review(),
            count: counts.data?.offlineReview ?? null,
            attention: true,
            current: path === `${base}/offline-review`,
          },
        ]
      : []),
  ]);

  const today = $derived(formatDateKey(dateKey(Date.now(), { timeZone: orders.timezone })));

  // ── Jump to order (ORD-FR-15) ────────────────────────────────────────
  let number = $state('');
  let jumpError = $state<string | null>(null);
  let jumping = $state(false);
  async function jump(event: SubmitEvent) {
    event.preventDefault();
    const q = number.trim().toUpperCase();
    if (!q) return;
    jumping = true;
    jumpError = null;
    try {
      // A short number ("C2D4") is matched against today's open orders first.
      const local = (active.data ?? []).find((o) => o.orderNumber.toUpperCase().endsWith(`-${q}`));
      const id = local?.id ?? (await fetchOrderByNumber(client, orders.businessId, q)).id;
      number = '';
      await goto(`${base}/${id}`);
    } catch (failure) {
      jumpError =
        failure instanceof ApiError && failure.status === 404
          ? m.orders_jump_none({ number: q })
          : m.orders_jump_failed();
    } finally {
      jumping = false;
    }
  }
</script>

<div class="flex flex-col">
  <PageHeader title={label} class="gap-4">
    {#snippet meta()}
      <span>{today} · {timeZoneLabel(orders.timezone)}</span>
      <ConnectionIndicator state={indicator} pollSeconds={15} />
    {/snippet}
    {#snippet actions()}
      {#if orders.access.kitchen}
        <span class="max-sm:hidden">
          <KitchenEntry
            kitchen={orders.access.kitchen}
            businessId={orders.businessId}
            tenant={orders.tenant}
          />
        </span>
      {/if}
      <form
        class="flex w-full flex-col gap-1 sm:w-auto"
        onsubmit={jump}
        role="search"
        aria-label={m.orders_jump_label()}
      >
        <div class="relative">
          <Icon
            name="hash"
            class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            bind:value={number}
            aria-label={m.orders_jump_number()}
            aria-describedby={jumpError ? 'jump-error' : undefined}
            aria-invalid={jumpError ? 'true' : undefined}
            placeholder={m.orders_jump_placeholder()}
            autocomplete="off"
            spellcheck={false}
            disabled={jumping}
            class={cn('h-11 w-full pl-9 uppercase placeholder:normal-case sm:w-56')}
          />
        </div>
        {#if jumpError}<p id="jump-error" class="text-[0.8125rem] text-destructive">
            {jumpError}
          </p>{/if}
      </form>
    {/snippet}
    {#snippet tabs()}
      <div class="min-w-0 border-b">
        <PageTabs label={m.orders_views({ label })} tabs={tabList} />
      </div>
    {/snippet}
  </PageHeader>
  <div class="pt-6">
    {#if path === base}
      <!-- One-time install hint on the Orders home (pwa-brief §5.1). -->
      <InstallHint class="mb-6" />
    {/if}
    {@render children()}
  </div>
</div>
