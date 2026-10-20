<script lang="ts">
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import {
    adminConsoleKeys,
    adminStatusView,
    auditActionLabel,
    fetchAdminBusiness,
    fetchAdminBusinessAudit,
    fetchAdminBusinessOrders,
    fetchAdminBusinessPayments,
    fetchAdminUsers,
    fetchPlatformAudit,
    formatDateTime,
    invalidateAdmin,
    setAdminBusinessStatus,
    sourceLabel,
    transferAdminBusiness,
    verifyBusinessAuditChain,
    UserInputError,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    Combobox,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    PageTabs,
    Skeleton,
    StatusBadge,
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import AuditChainCheck from '$lib/admin/AuditChainCheck.svelte';
  import LegalHoldControl from '$lib/admin/LegalHoldControl.svelte';
  import ImpersonateDialog from '$lib/admin/ImpersonateDialog.svelte';
  import RevealDialog from '$lib/admin/RevealDialog.svelte';
  import GuestBrandingResetDialog from '$lib/admin/GuestBrandingResetDialog.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import SubscriptionDrawer from '$lib/admin/SubscriptionDrawer.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import {
    businessStatusView,
    businessTypeLabel,
    dateOrDash,
    decimalMoney,
  } from '$lib/admin/format';
  import { billingDate } from '$lib/billing/copy';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa03 Business detail (platform-admin §15.1): header (name, type, status,
   * plan, owner), tabs Overview · Billing · Orders · Payments · Audit, and
   * the actions Suspend/Activate/Restore, Transfer ownership and Impersonate
   * owner, and (GC4) Reset guest page branding for takedowns. Each tab is
   * one read audit on the server. Customer details on orders are masked
   * (D19); Reveal shows one order's contact after a reason and is audited.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const id = $derived(page.params.id ?? '');

  const TABS = ['overview', 'billing', 'orders', 'payments', 'audit'] as const;
  type Tab = (typeof TABS)[number];
  const tab = $derived.by((): Tab => {
    const t = page.url.searchParams.get('tab');
    return (TABS as readonly string[]).includes(t ?? '') ? (t as Tab) : 'overview';
  });

  const detail = createQuery(() => ({
    queryKey: adminConsoleKeys.business(id),
    queryFn: () => fetchAdminBusiness(client, id),
    ...listFreshness,
  }));
  const section = sectionState(
    () => detail,
    () => ({ isEmpty: () => false }),
  );

  // Each tab is its own newest-first list with its own page key
  // (`orders_page`…) and snapshot, so page 2 never repeats a row.
  const tabSpec = (prefix: string) =>
    new AdminList({ prefix, facets: {}, sortKeys: ['createdAt'], defaultSort: 'createdAt' });
  const ordersList = tabSpec('orders');
  const paymentsList = tabSpec('payments');
  const auditList = tabSpec('audit');
  const tabQuery = (l: AdminList) => {
    const { page: p, asOf } = l.params as { page: number; asOf?: string };
    return asOf ? { page: p, asOf } : { page: p };
  };

  const orders = createQuery(() => ({
    queryKey: adminConsoleKeys.businessTab(id, 'orders', tabQuery(ordersList)),
    queryFn: () => fetchAdminBusinessOrders(client, id, tabQuery(ordersList)),
    enabled: tab === 'orders',
    ...listFreshness,
    placeholderData: (previous) => previous,
  }));
  const payments = createQuery(() => ({
    queryKey: adminConsoleKeys.businessTab(id, 'payments', tabQuery(paymentsList)),
    queryFn: () => fetchAdminBusinessPayments(client, id, tabQuery(paymentsList)),
    enabled: tab === 'payments',
    ...listFreshness,
    placeholderData: (previous) => previous,
  }));
  const tenantAudit = createQuery(() => ({
    queryKey: adminConsoleKeys.businessTab(id, 'audit', tabQuery(auditList)),
    queryFn: () => fetchAdminBusinessAudit(client, id, tabQuery(auditList)),
    enabled: tab === 'audit',
    ...listFreshness,
    placeholderData: (previous) => previous,
  }));
  $effect(() => {
    if (orders.data && !orders.isPlaceholderData) ordersList.remember(orders.data.asOf);
    if (payments.data && !payments.isPlaceholderData) paymentsList.remember(payments.data.asOf);
    if (tenantAudit.data && !tenantAudit.isPlaceholderData)
      auditList.remember(tenantAudit.data.asOf);
  });
  const platformAudit = createQuery(() => ({
    queryKey: adminConsoleKeys.audit({ businessId: id }),
    queryFn: () => fetchPlatformAudit(client, { businessId: id }),
    enabled: tab === 'audit' || tab === 'billing',
    ...listFreshness,
  }));

  const tabs = $derived(
    TABS.map((t) => ({
      href: `/admin/businesses/${id}${t === 'overview' ? '' : `?tab=${t}`}`,
      label: t === 'audit' ? 'Audit' : t.charAt(0).toUpperCase() + t.slice(1),
      current: t === tab,
    })),
  );

  const refresh = () => invalidateAdmin(queryClient);

  // ── Actions ────────────────────────────────────────────────────────────
  let statusOpen = $state(false);
  let statusTarget = $state<'active' | 'suspended'>('suspended');
  let statusReason = $state('');
  async function changeStatus() {
    if (statusReason.trim().length < 3) throw new UserInputError('Give a reason.');
    await setAdminBusinessStatus(client, id, statusTarget, statusReason.trim());
    statusReason = '';
    await refresh();
    toast.success(statusTarget === 'suspended' ? 'Business suspended' : 'Business is active');
  }

  let transferOpen = $state(false);
  let transferTo = $state('');
  let transferReason = $state('');
  let ownerSearch = $state('');
  const candidates = createQuery(() => ({
    queryKey: adminConsoleKeys.users({ page: 1, search: ownerSearch, picker: true }),
    queryFn: () => fetchAdminUsers(client, { page: 1, search: ownerSearch }),
    enabled: transferOpen && ownerSearch.trim().length >= 2,
  }));
  const candidateOptions = $derived(
    (candidates.data?.data ?? [])
      .filter((u) => u.id !== detail.data?.owner?.id && !u.banned)
      .map((u) => ({ value: u.id, label: u.name ? `${u.name} · ${u.email}` : u.email })),
  );
  async function transfer() {
    if (!transferTo) throw new UserInputError('Choose the new owner.');
    if (transferReason.trim().length < 3) throw new UserInputError('Give a reason.');
    await transferAdminBusiness(client, id, transferTo, transferReason.trim());
    transferTo = '';
    transferReason = '';
    await refresh();
    toast.success('Ownership transferred');
  }

  let impersonateOpen = $state(false);

  let guestResetOpen = $state(false);

  let revealOpen = $state(false);
  let revealOrder = $state<{ id: string; number: string } | null>(null);

  let drawerOpen = $state(false);
  let drawerId = $state<string | null>(null);
</script>

<svelte:head
  ><title>{detail.data?.name ?? 'Business'} · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head
>

<div class="flex flex-col gap-6">
  <a
    href="/admin/businesses"
    class="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    ><Icon name="arrow-left" size={16} /> Businesses</a
  >

  {#if section.current.status === 'loading'}
    <div class="flex flex-col gap-3" aria-busy="true" aria-label="Loading the business">
      <Skeleton class="h-9 w-72" />
      <Skeleton class="h-4 w-96" />
      <Skeleton class="mt-6 h-10 w-full" />
    </div>
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load this business"
      message={section.current.error.message}
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    />
  {:else if detail.data}
    {@const b = detail.data}
    {@const status = businessStatusView(b.status)}
    {@const live = b.subscriptions.find((s) => s.id === b.liveSubscriptionId) ?? null}
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex min-w-0 items-center gap-4">
        <BusinessMark name={b.name} logo={b.logo} size="xl" />
        <div class="flex min-w-0 flex-col gap-2">
          <h1
            class="text-[1.75rem] leading-tight font-semibold tracking-[-0.03em] text-foreground sm:text-[2rem]"
          >
            {b.name}
          </h1>
          <div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{businessTypeLabel(b.type)}</span>
            <span aria-hidden="true">·</span>
            <StatusBadge tone={status.tone} label={status.label} />
            {#if live}<Badge tone="outline">{live.plan.displayName}</Badge>{/if}
            {#if b.owner}
              <span aria-hidden="true">·</span>
              <span
                >Owner <a
                  href="/admin/users/{b.owner.id}"
                  class="font-medium text-foreground hover:underline"
                  >{b.owner.name || b.owner.email}</a
                ></span
              >
            {/if}
          </div>
        </div>
      </div>
      <div class="flex flex-wrap gap-2">
        {#if b.owner}
          <Button variant="outline" onclick={() => (impersonateOpen = true)}
            ><Icon name="eye" /> Impersonate owner</Button
          >
        {/if}
        <Button variant="outline" onclick={() => (transferOpen = true)}
          ><Icon name="transfer" /> Transfer ownership</Button
        >
        {#if b.status === 'active'}
          <Button
            variant="destructive"
            onclick={() => {
              statusTarget = 'suspended';
              statusOpen = true;
            }}><Icon name="suspend" /> Suspend</Button
          >
        {:else}
          <Button
            onclick={() => {
              statusTarget = 'active';
              statusOpen = true;
            }}><Icon name="reactivate" /> {b.status === 'deleted' ? 'Restore' : 'Activate'}</Button
          >
        {/if}
      </div>
    </header>

    <div class="border-b"><PageTabs {tabs} label="Business sections" /></div>

    {#if tab === 'overview'}
      <dl class="grid grid-cols-2 gap-x-8 gap-y-5 border-b pb-6 sm:grid-cols-4">
        {#each [['Orders', b._count.orders], ['Payments', b._count.payments], ['Team', b._count.businessUsers], ['Menu items', b._count.menuItems], ['Tables', b._count.tables], ['Inventory items', b._count.inventoryItems], ['Expenses', b._count.expenses]] as [label, n] (label)}
          <div class="flex flex-col gap-1">
            <dt class="text-xs text-muted-foreground">{label}</dt>
            <dd class="text-lg font-semibold tabular-nums">
              {new Intl.NumberFormat('en-IN').format(Number(n))}
            </dd>
          </div>
        {/each}
        <div class="flex flex-col gap-1">
          <dt class="text-xs text-muted-foreground">Completed payments</dt>
          <dd class="flex flex-col text-lg font-semibold tabular-nums">
            {#each b.completedPayments as m (m.currency)}
              <span>{decimalMoney(m.amount, m.currency)}</span>
            {:else}<span>—</span>{/each}
          </dd>
        </div>
      </dl>
      <div class="grid gap-10 xl:grid-cols-2">
        <section aria-labelledby="members" class="flex flex-col gap-3">
          <h2 id="members" class="text-base font-semibold">Team</h2>
          <ul class="flex flex-col divide-y border-y">
            {#each b.businessUsers as m (m.id)}
              <li class="flex items-center gap-3 py-2.5">
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-sm font-medium">{m.user?.name ?? 'Unknown'}</span>
                  <span class="truncate text-xs text-muted-foreground">{m.user?.email ?? ''}</span>
                </span>
                <Badge tone="neutral">{m.role.replace(/_/g, ' ')}</Badge>
                {#if m.status !== 'active'}<Badge tone="warning">{m.status}</Badge>{/if}
              </li>
            {:else}
              <li class="py-3 text-sm text-muted-foreground">No members.</li>
            {/each}
          </ul>
        </section>
        <section aria-labelledby="recent-orders" class="flex flex-col gap-3">
          <h2 id="recent-orders" class="text-base font-semibold">Recent orders</h2>
          <ul class="flex flex-col divide-y border-y">
            {#each b.recentOrders as o (o.id)}
              <li class="flex items-center gap-3 py-2.5 text-sm">
                <span class="font-medium tabular-nums">#{o.orderNumber}</span>
                <span class="text-muted-foreground">{o.status.replace(/_/g, ' ')}</span>
                <span class="ml-auto text-xs text-muted-foreground tabular-nums"
                  >{formatDateTime(o.createdAt)}</span
                >
              </li>
            {:else}
              <li class="py-3 text-sm text-muted-foreground">No orders yet.</li>
            {/each}
          </ul>
        </section>
      </div>
      <section
        aria-labelledby="guest-pages"
        class="flex flex-col gap-3 border-t pt-6 sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="flex max-w-prose flex-col gap-1">
          <h2 id="guest-pages" class="text-base font-semibold">Guest pages</h2>
          <p class="text-sm text-muted-foreground">
            For a takedown request: removes the cover photo, announcement, about text, links and the
            featured row title from its QR and online pages. Audited with a reason.
          </p>
        </div>
        <Button variant="outline" class="shrink-0" onclick={() => (guestResetOpen = true)}
          ><Icon name="refresh" /> Reset guest page branding</Button
        >
      </section>
    {:else if tab === 'billing'}
      <section aria-labelledby="billing-rows" class="flex flex-col gap-3">
        <div class="flex items-baseline justify-between">
          <h2 id="billing-rows" class="text-base font-semibold">Subscriptions</h2>
          <p class="text-sm text-muted-foreground">
            Billing actions go through Dodo and need a reason. Open a row to act.
          </p>
        </div>
        <Table.Root label="Subscription rows, newest first" rowNavigation>
          <Table.Header>
            <tr class="border-b">
              <Table.Head>Plan</Table.Head>
              <Table.Head>Status</Table.Head>
              <Table.Head>Source</Table.Head>
              <Table.Head>Renews or ends</Table.Head>
              <Table.Head>Started</Table.Head>
            </tr>
          </Table.Header>
          <Table.Body>
            {#each b.subscriptions as s (s.id)}
              {@const view = adminStatusView({
                status: s.status,
                source: s.source,
                cancelAtPeriodEnd: s.cancelAtPeriodEnd,
                currentPeriodEnd: s.currentPeriodEnd,
                trialEnd: s.trialEnd,
                compUntil: s.compUntil,
              })}
              <Table.Row
                interactive
                class="cursor-pointer"
                onclick={() => {
                  drawerId = s.id;
                  drawerOpen = true;
                }}
              >
                <Table.Cell class="h-14">
                  <Button
                    variant="link"
                    size="sm"
                    class="px-0 font-medium text-foreground"
                    data-row-primary
                    onclick={(e: MouseEvent) => {
                      e.stopPropagation();
                      drawerId = s.id;
                      drawerOpen = true;
                    }}>{s.plan.displayName}</Button
                  >
                  {#if s.id === b.liveSubscriptionId}<Badge tone="info" class="ml-2">Live</Badge
                    >{/if}
                </Table.Cell>
                <Table.Cell><StatusBadge tone={view.tone} label={view.label} /></Table.Cell>
                <Table.Cell class="text-sm">{sourceLabel(s.source)}</Table.Cell>
                <Table.Cell class="text-sm tabular-nums"
                  >{s.currentPeriodEnd
                    ? billingDate(s.currentPeriodEnd)
                    : s.compUntil
                      ? billingDate(s.compUntil)
                      : s.trialEnd
                        ? billingDate(s.trialEnd)
                        : '—'}</Table.Cell
                >
                <Table.Cell class="text-sm text-muted-foreground tabular-nums"
                  >{dateOrDash(s.createdAt)}</Table.Cell
                >
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </section>
    {:else if tab === 'orders'}
      <p class="text-sm text-muted-foreground">
        Customer details are masked. Reveal shows one order’s contact; you give a reason and it goes
        on the audit log.
      </p>
      <ListToolbar
        list={ordersList}
        label="Orders"
        total={orders.data?.total}
        noun={['order', 'orders']}
        updatedAt={orders.dataUpdatedAt}
        fetching={orders.isFetching}
        onRefresh={() => {
          ordersList.release();
          void orders.refetch();
        }}
      />
      {#if !orders.data}
        <TableSkeleton
          label="Loading orders"
          headers={['Order', 'Status', 'Channel', 'Customer', 'Total', 'Placed']}
        />
      {:else if orders.data.data.length === 0}
        <EmptyState align="start" level={3} icon="orders" title="No orders yet" />
      {:else}
        <Table.Root label="Orders, newest first">
          <Table.Header>
            <tr class="border-b">
              <Table.Head>Order</Table.Head>
              <Table.Head>Status</Table.Head>
              <Table.Head>Channel</Table.Head>
              <Table.Head>Customer</Table.Head>
              <Table.Head numeric>Total</Table.Head>
              <Table.Head>Placed</Table.Head>
              <Table.Head><span class="sr-only">Reveal</span></Table.Head>
            </tr>
          </Table.Header>
          <Table.Body>
            {#each orders.data.data as o (o.id)}
              <Table.Row>
                <Table.Cell class="h-12 text-sm font-medium tabular-nums"
                  >#{o.orderNumber}</Table.Cell
                >
                <Table.Cell class="text-sm"
                  >{o.status.replace(/_/g, ' ')} · {o.paymentStatus.replace(/_/g, ' ')}</Table.Cell
                >
                <Table.Cell class="text-sm text-muted-foreground"
                  >{(o.orderChannel ?? o.orderType ?? '—').replace(/_/g, ' ')}</Table.Cell
                >
                <Table.Cell class="text-sm tabular-nums">
                  {[o.customer.initial, o.customer.phoneMasked].filter(Boolean).join(' · ') || '—'}
                </Table.Cell>
                <Table.Cell numeric class="text-sm font-medium"
                  >{decimalMoney(o.total, o.currency)}</Table.Cell
                >
                <Table.Cell class="text-sm text-muted-foreground tabular-nums"
                  >{formatDateTime(o.createdAt)}</Table.Cell
                >
                <Table.Cell class="text-right">
                  {#if o.customer.initial || o.customer.phoneMasked || o.customer.hasDeliveryAddress}
                    <Button
                      size="sm"
                      variant="ghost"
                      onclick={() => {
                        revealOrder = { id: o.id, number: o.orderNumber };
                        revealOpen = true;
                      }}><Icon name="eye" size={16} /> Reveal</Button
                    >
                  {/if}
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
        <Pager
          page={orders.data.page}
          totalPages={orders.data.totalPages}
          onPage={(p) => ordersList.setPage(p)}
        />
      {/if}
    {:else if tab === 'payments'}
      <ListToolbar
        list={paymentsList}
        label="Payments"
        total={payments.data?.total}
        noun={['payment', 'payments']}
        updatedAt={payments.dataUpdatedAt}
        fetching={payments.isFetching}
        onRefresh={() => {
          paymentsList.release();
          void payments.refetch();
        }}
      />
      {#if !payments.data}
        <TableSkeleton
          label="Loading payments"
          headers={['Payment', 'Order', 'Method', 'Status', 'Amount', 'Date']}
        />
      {:else if payments.data.data.length === 0}
        <EmptyState align="start" level={3} icon="payments" title="No payments yet" />
      {:else}
        <Table.Root label="Payments, newest first">
          <Table.Header>
            <tr class="border-b">
              <Table.Head>Payment</Table.Head>
              <Table.Head>Order</Table.Head>
              <Table.Head>Method</Table.Head>
              <Table.Head>Status</Table.Head>
              <Table.Head numeric>Amount</Table.Head>
              <Table.Head>Date</Table.Head>
            </tr>
          </Table.Header>
          <Table.Body>
            {#each payments.data.data as p (p.id)}
              <Table.Row>
                <Table.Cell class="h-12 text-sm font-medium tabular-nums"
                  >{p.paymentNumber}</Table.Cell
                >
                <Table.Cell class="text-sm tabular-nums">#{p.orderNumber}</Table.Cell>
                <Table.Cell class="text-sm"
                  >{p.method.replace(/_/g, ' ')}{p.gatewayType
                    ? ` · ${p.gatewayType}`
                    : ''}</Table.Cell
                >
                <Table.Cell class="text-sm">{p.status.replace(/_/g, ' ')}</Table.Cell>
                <Table.Cell numeric class="text-sm font-medium"
                  >{decimalMoney(p.amount, p.currency)}</Table.Cell
                >
                <Table.Cell class="text-sm text-muted-foreground tabular-nums"
                  >{formatDateTime(p.processedAt ?? p.createdAt)}</Table.Cell
                >
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
        <Pager
          page={payments.data.page}
          totalPages={payments.data.totalPages}
          onPage={(p) => paymentsList.setPage(p)}
        />
      {/if}
    {:else if tab === 'audit'}
      <LegalHoldControl
        {client}
        businessId={id}
        until={(b.legalHoldUntil as string | null | undefined) ?? null}
        onChanged={refresh}
      />
      <AuditChainCheck
        subject="this business’s audit log"
        run={() => verifyBusinessAuditChain(client, id)}
      />
      <section aria-labelledby="platform-rows" class="flex flex-col gap-3">
        <h2 id="platform-rows" class="text-base font-semibold">Platform actions</h2>
        <ul class="flex flex-col divide-y border-y">
          {#each platformAudit.data?.data ?? [] as row (row.id)}
            <li class="grid grid-cols-[10rem_minmax(0,1fr)] gap-3 py-2.5 text-sm">
              <time class="text-muted-foreground tabular-nums">{formatDateTime(row.createdAt)}</time
              >
              <span class="flex flex-col">
                <span class="font-medium">{auditActionLabel(row.action)}</span>
                <span class="text-muted-foreground"
                  >{row.actorLabel ?? 'System'}{row.reason ? ` · ${row.reason}` : ''}</span
                >
              </span>
            </li>
          {:else}
            <li class="py-3 text-sm text-muted-foreground">
              {platformAudit.data ? 'No platform actions on this business.' : 'Loading…'}
            </li>
          {/each}
        </ul>
      </section>
      <section aria-labelledby="tenant-rows" class="flex flex-col gap-3">
        <h2 id="tenant-rows" class="text-base font-semibold">The business’s own audit log</h2>
        <ListToolbar
          list={auditList}
          label="Business audit log"
          total={tenantAudit.data?.total}
          noun={['entry', 'entries']}
          updatedAt={tenantAudit.dataUpdatedAt}
          fetching={tenantAudit.isFetching}
          onRefresh={() => {
            auditList.release();
            void tenantAudit.refetch();
          }}
        />
        {#if !tenantAudit.data}
          <TableSkeleton label="Loading the audit log" headers={['Time', 'Who', 'Action', 'On']} />
        {:else}
          <Table.Root label="Business audit log, newest first">
            <Table.Header>
              <tr class="border-b">
                <Table.Head>Time</Table.Head>
                <Table.Head>Who</Table.Head>
                <Table.Head>Action</Table.Head>
                <Table.Head>On</Table.Head>
              </tr>
            </Table.Header>
            <Table.Body>
              {#each tenantAudit.data.data as l (l.id)}
                <Table.Row>
                  <Table.Cell class="h-12 text-sm text-muted-foreground tabular-nums"
                    >{formatDateTime(l.createdAt)}</Table.Cell
                  >
                  <Table.Cell class="text-sm"
                    >{l.user?.name ?? l.user?.email ?? 'System'}
                    {#if l.details && 'impersonatorId' in l.details}<Badge
                        tone="warning"
                        class="ml-1">Support</Badge
                      >{/if}</Table.Cell
                  >
                  <Table.Cell class="text-sm font-medium">{l.action}</Table.Cell>
                  <Table.Cell class="text-sm text-muted-foreground">{l.resource}</Table.Cell>
                </Table.Row>
              {:else}
                <Table.Row
                  ><Table.Cell class="text-sm text-muted-foreground">No entries.</Table.Cell
                  ></Table.Row
                >
              {/each}
            </Table.Body>
          </Table.Root>
          <Pager
            page={tenantAudit.data.page}
            totalPages={tenantAudit.data.totalPages}
            onPage={(p) => auditList.setPage(p)}
          />
        {/if}
      </section>
    {/if}

    <ConfirmDialog
      bind:open={statusOpen}
      title={statusTarget === 'suspended' ? `Suspend ${b.name}?` : `Make ${b.name} active?`}
      description={statusTarget === 'suspended'
        ? 'Its team loses access at once, including the POS. Billing is not changed: cancel the plan separately if needed.'
        : 'Its team gets access back at once.'}
      confirmLabel={statusTarget === 'suspended'
        ? 'Suspend'
        : b.status === 'deleted'
          ? 'Restore'
          : 'Activate'}
      tone={statusTarget === 'suspended' ? 'destructive' : 'primary'}
      onConfirm={changeStatus}
    >
      <Field.Root required>
        <Field.Label>Reason</Field.Label>
        <Textarea bind:value={statusReason} rows={2} maxlength={500} />
      </Field.Root>
    </ConfirmDialog>

    <ConfirmDialog
      bind:open={transferOpen}
      title="Transfer ownership"
      description="The new owner gets full control. {b.owner?.name ||
        b.owner?.email ||
        'The current owner'} stays on the team as a manager. A paid plan the old owner pays for is set to cancel at the end of its period, and the new owner is emailed to choose a plan."
      confirmLabel="Transfer"
      onConfirm={transfer}
    >
      <div class="flex flex-col gap-4">
        <Field.Root required>
          <Field.Label>New owner</Field.Label>
          <Combobox
            options={candidateOptions}
            value={transferTo}
            placeholder="Search by name or email"
            emptyText={ownerSearch.trim().length < 2
              ? 'Type at least 2 characters'
              : 'No matching user'}
            onSearch={(q) => (ownerSearch = q)}
            onValueChange={(v) => (transferTo = v)}
          />
          <Field.Description>Banned accounts can’t own a business.</Field.Description>
        </Field.Root>
        <Field.Root required>
          <Field.Label>Reason</Field.Label>
          <Textarea bind:value={transferReason} rows={2} maxlength={500} />
        </Field.Root>
      </div>
    </ConfirmDialog>

    {#if b.owner}
      <ImpersonateDialog
        bind:open={impersonateOpen}
        {client}
        user={{ id: b.owner.id, name: b.owner.name, email: b.owner.email }}
        landing="/{b.type}/{b.slug}"
      />
    {/if}

    <RevealDialog bind:open={revealOpen} {client} businessId={b.id} order={revealOrder} />

    <GuestBrandingResetDialog
      bind:open={guestResetOpen}
      {client}
      business={{ id: b.id, name: b.name }}
      onDone={refresh}
    />
  {/if}
</div>

<SubscriptionDrawer bind:open={drawerOpen} id={drawerId} {client} />
