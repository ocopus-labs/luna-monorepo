<script lang="ts">
  import {
    ApiError,
    dateKey,
    fetchOfflineReviews,
    fetchOrderByNumber,
    formatDateKey,
    offlineReviewKeys,
    timeZoneLabel,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { getFeatureLabel } from '@ocopus/domain/browser';
  import { ConnectionIndicator, Icon, Input, PageTabs, cn } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { ordersPage } from '$lib/orders/access';
  import { useOrdersLive } from '$lib/orders/live.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import KitchenEntry from '$lib/orders/KitchenEntry.svelte';
  import InstallHint from '$lib/pwa/InstallHint.svelte';
  import {
    activeQuery,
    approvalsQuery,
    openOrders,
    refreshLive,
    setWorkspace,
  } from '$lib/orders/workspace';
  import { browserStaffClient } from '$lib/session/staff';
  import type { LayoutProps } from './$types';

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
    data.outcome === 'ok' && data.context
      ? getFeatureLabel('orders', data.context.business.type)
      : 'Orders',
  );

  const live = useOrdersLive(
    () => orders?.businessId ?? null,
    () => orders && refreshLive(queryClient, orders.businessId),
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
  const approvals = createQuery(() => approvalsQuery(workspace, 0, 1));
  const offlineOpen = createQuery(() => ({
    queryKey: offlineReviewKeys.list(orders.businessId, 'open'),
    queryFn: () => fetchOfflineReviews(client, orders.businessId, 'open'),
    enabled: orders.access.offlineReview,
    staleTime: 60_000,
  }));
  const base = $derived(`${orders.tenant}/orders`);
  const path = $derived(page.url.pathname.replace(/\/+$/, ''));
  const tabs = $derived([
    { href: base, label: 'Overview', current: path === base },
    {
      href: `${base}/pending`,
      label: 'Open',
      count: active.data ? openOrders(active.data).length : null,
      current: path === `${base}/pending`,
    },
    {
      href: `${base}/pending-approval`,
      label: 'Approval',
      count: approvals.data?.total ?? null,
      attention: true,
      current: path === `${base}/pending-approval`,
    },
    { href: `${base}/history`, label: 'History', current: path === `${base}/history` },
    { href: `${base}/completed`, label: 'Completed', current: path === `${base}/completed` },
    // OFF-04: orders the tills took offline that need a manager's look.
    ...(orders.access.offlineReview
      ? [
          {
            href: `${base}/offline-review`,
            label: 'Offline review',
            count: offlineOpen.data?.open ?? null,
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
          ? `No order ${q}`
          : "Couldn't look that up. Try again.";
    } finally {
      jumping = false;
    }
  }
</script>

<div class="flex flex-col">
  <header class="flex flex-col gap-4 pb-2">
    <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-1 items-start justify-between gap-3 sm:flex-none">
        <div class="flex min-w-0 flex-col gap-1">
          <h1
            class="text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.03em] text-foreground sm:text-[2rem]"
          >
            {label}
          </h1>
          <p class="text-[0.8125rem] leading-5 text-muted-foreground">
            {today} · {timeZoneLabel(orders.timezone)}
          </p>
        </div>
        <ConnectionIndicator state={indicator} pollSeconds={15} class="mt-1 sm:hidden" />
      </div>
      <div class="flex w-full flex-wrap items-start gap-2 sm:w-auto">
        {#if orders.access.kitchen}
          <span class="max-sm:hidden">
            <KitchenEntry
              kitchen={orders.access.kitchen}
              businessId={orders.businessId}
              tenant={orders.tenant}
            />
          </span>
        {/if}
        <ConnectionIndicator state={indicator} pollSeconds={15} class="mt-2 max-sm:hidden" />
        <form
          class="flex flex-1 flex-col gap-1 sm:flex-none"
          onsubmit={jump}
          role="search"
          aria-label="Jump to an order"
        >
          <div class="relative">
            <Icon
              name="hash"
              class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              bind:value={number}
              aria-label="Order number"
              aria-describedby={jumpError ? 'jump-error' : undefined}
              aria-invalid={jumpError ? 'true' : undefined}
              placeholder="Jump to order no."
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
      </div>
    </div>
    <div class="border-b">
      <PageTabs label="{label} views" {tabs} />
    </div>
  </header>
  <div class="pt-6">
    {#if path === base}
      <!-- One-time install hint on the Orders home (pwa-brief §5.1). -->
      <InstallHint class="mb-6" />
    {/if}
    {@render children()}
  </div>
</div>
