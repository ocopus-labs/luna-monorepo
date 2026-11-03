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
    type AdminBusinessDetail,
    type AdminBusinessOrderList,
    type AdminBusinessPaymentList,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    Combobox,
    DataTable,
    DropdownMenu,
    ErrorState,
    FactList,
    Field,
    FormSkeleton,
    PageEmpty,
    Icon,
    IconButton,
    PageHeader,
    PageTabs,
    Section,
    Textarea,
    actionsColumn,
    createDataTable,
    moneyColumn,
    namesText,
    textColumn,
    toast,
    type Fact,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import AuditChainCheck from '$lib/admin/AuditChainCheck.svelte';
  import LegalHoldControl from '$lib/admin/LegalHoldControl.svelte';
  import ImpersonateDialog from '$lib/admin/ImpersonateDialog.svelte';
  import RevealDialog from '$lib/admin/RevealDialog.svelte';
  import GuestBrandingResetDialog from '$lib/admin/GuestBrandingResetDialog.svelte';
  import SubscriptionDrawer from '$lib/admin/SubscriptionDrawer.svelte';
  import {
    businessStatusView,
    businessTypeLabel,
    dateOrDash,
    decimalMoney,
  } from '$lib/admin/format';
  import { billingDate, count } from '$lib/billing/copy';
  import { roleLabel as teamRoleLabel } from '$lib/team/format';
  import { orderPaymentStatusLabel, orderStatusLabel, orderTypeLabel } from '$lib/i18n/labels';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { setUrlParams } from '$lib/admin/url';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa03 Business detail (platform-admin §15.1; UI-4g Detail): the header
   * (name, type, plan, owner; an exception badge only when it isn't
   * active), Act as owner, and the rest in the overflow menu (Transfer
   * ownership, Reset guest page branding, Suspend/Activate/Restore). Tabs
   * Overview · Billing · Orders · Payments · Audit; each tab is one read
   * audit on the server and pages newest first through the URL. Customer
   * details on orders are masked (D19); Reveal shows one order's contact
   * after a reason and is audited.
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
  const b = $derived<AdminBusinessDetail | undefined>(detail.data);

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
    placeholderData: (previous: AdminBusinessOrderList | undefined) => previous,
  }));
  const payments = createQuery(() => ({
    queryKey: adminConsoleKeys.businessTab(id, 'payments', tabQuery(paymentsList)),
    queryFn: () => fetchAdminBusinessPayments(client, id, tabQuery(paymentsList)),
    enabled: tab === 'payments',
    ...listFreshness,
    placeholderData: (previous: AdminBusinessPaymentList | undefined) => previous,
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
    enabled: tab === 'audit',
    ...listFreshness,
  }));

  const tabsList = $derived(
    TABS.map((t) => ({
      href: `/admin/businesses/${id}${t === 'overview' ? '' : `?tab=${t}`}`,
      label: t.charAt(0).toUpperCase() + t.slice(1),
      current: t === tab,
    })),
  );

  const refresh = () => invalidateAdmin(queryClient);
  const words = (s: string) => {
    const t = s.replace(/[._]/g, ' ').trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
  };

  // ── Overview ──────────────────────────────────────────────────────────
  const live = $derived(b?.subscriptions.find((s) => s.id === b.liveSubscriptionId) ?? null);
  // The first three are facts; the rest are one line under them.
  const COUNTS: [key: keyof AdminBusinessDetail['_count'], label: string][] = [
    ['orders', 'Orders'],
    ['businessUsers', 'Team'],
    ['menuItems', 'Catalogue items'],
  ];
  const MORE: [key: keyof AdminBusinessDetail['_count'], one: string, many: string][] = [
    ['payments', 'payment', 'payments'],
    ['tables', 'table', 'tables'],
    ['inventoryItems', 'stock item', 'stock items'],
    ['expenses', 'expense', 'expenses'],
  ];
  const facts = $derived.by((): Fact[] => {
    if (!b) return [];
    const out: Fact[] = [];
    for (const [key, label] of COUNTS) {
      const n = Number(b._count[key] ?? 0);
      if (n > 0) out.push({ id: key, label, value: count(n) });
    }
    if (b.completedPayments.length > 0) {
      out.push({
        id: 'paid',
        label: 'Paid by customers',
        value: b.completedPayments.map((m) => decimalMoney(m.amount, m.currency)).join(' · '),
        sub: 'Completed payments, all time',
      });
    }
    out.push({ id: 'created', label: 'Created', value: dateOrDash(b.createdAt) });
    return out;
  });
  const moreLine = $derived.by(() => {
    if (!b) return null;
    const parts = MORE.map(([key, one, many]) => {
      const n = Number(b._count[key] ?? 0);
      return n > 0 ? `${count(n)} ${n === 1 ? one : many}` : null;
    }).filter(Boolean);
    const zero = [
      ...COUNTS.map(([k, l]) => [k, l.toLowerCase()] as const),
      ...MORE.map(([k, , many]) => [k, many] as const),
    ]
      .filter(([k]) => Number(b._count[k] ?? 0) === 0)
      .map(([, l]) => l);
    return [
      parts.length ? `Also ${namesText(parts as string[], 4)}.` : null,
      zero.length ? `No ${namesText(zero, 7)} yet.` : null,
    ]
      .filter(Boolean)
      .join(' ');
  });

  const planWords = $derived.by(() => {
    if (!live) return 'Free';
    const state = adminStatusView({
      status: live.status,
      source: live.source,
      cancelAtPeriodEnd: live.cancelAtPeriodEnd,
      currentPeriodEnd: live.currentPeriodEnd,
      trialEnd: live.trialEnd,
      compUntil: live.compUntil,
    }).label;
    return state.toLowerCase() === live.plan.displayName.toLowerCase() ||
      state.toLowerCase() === 'free'
      ? live.plan.displayName
      : `${live.plan.displayName}, ${state.toLowerCase()}`;
  });

  /** An order's state only when it isn't the usual one (paid, or still open). */
  function orderException(status: string, paymentStatus: string): string | null {
    if (status === 'cancelled' || status === 'refunded') return orderStatusLabel(status);
    if (paymentStatus === 'refunded' || paymentStatus === 'partially_refunded')
      return orderPaymentStatusLabel(paymentStatus);
    return null;
  }

  type Member = AdminBusinessDetail['businessUsers'][number];
  const teamModel = createDataTable<Member>({
    get data() {
      return b?.businessUsers ?? [];
    },
    getRowId: (m) => m.id,
    columns: [
      textColumn<Member>({
        id: 'name',
        header: 'Person',
        value: (m) => m.user?.name ?? m.user?.email ?? 'Unknown',
        sub: (m) => (m.user?.name ? m.user.email : null),
        tag: (m) => (m.status !== 'active' ? words(m.status) : null),
        primary: true,
        def: { enableSorting: false },
      }),
      textColumn<Member>({
        id: 'role',
        header: 'Role',
        value: (m) => teamRoleLabel(m.role.toLowerCase()),
        def: { enableSorting: false, size: 150 },
      }),
    ],
  });
  type Recent = AdminBusinessDetail['recentOrders'][number];
  const recentModel = createDataTable<Recent>({
    get data() {
      return b?.recentOrders ?? [];
    },
    getRowId: (o) => o.id,
    columns: [
      textColumn<Recent>({
        id: 'order',
        header: 'Order',
        value: (o) => `#${o.orderNumber}`,
        tag: (o) => orderException(o.status, o.paymentStatus),
        primary: true,
        def: { enableSorting: false },
      }),
      textColumn<Recent>({
        id: 'placed',
        header: 'Placed',
        value: (o) => formatDateTime(o.createdAt),
        def: { enableSorting: false, size: 170 },
      }),
    ],
  });

  // ── Billing ───────────────────────────────────────────────────────────
  type Sub = AdminBusinessDetail['subscriptions'][number];
  const subModel = createDataTable<Sub>({
    get data() {
      return b?.subscriptions ?? [];
    },
    getRowId: (s) => s.id,
    columns: [
      textColumn<Sub>({
        id: 'plan',
        header: 'Plan',
        value: (s) => s.plan.displayName,
        sub: (s) => sourceLabel(s.source),
        tag: (s) => (s.id === b?.liveSubscriptionId ? 'Live' : null),
        primary: true,
        def: { enableSorting: false },
      }),
      textColumn<Sub>({
        id: 'status',
        header: 'Status',
        // Exceptions only: a running paid plan says nothing.
        value: (s) =>
          s.status === 'active' && !s.cancelAtPeriodEnd && s.source !== 'free'
            ? null
            : adminStatusView({
                status: s.status,
                source: s.source,
                cancelAtPeriodEnd: s.cancelAtPeriodEnd,
                currentPeriodEnd: s.currentPeriodEnd,
                trialEnd: s.trialEnd,
                compUntil: s.compUntil,
              }).label,
        def: { enableSorting: false, size: 200 },
      }),
      textColumn<Sub>({
        id: 'ends',
        header: 'Renews or ends',
        value: (s) => {
          const at = s.currentPeriodEnd ?? s.compUntil ?? s.trialEnd;
          return at ? billingDate(at) : null;
        },
        sub: (s) => `Started ${dateOrDash(s.createdAt)}`,
        def: { enableSorting: false, size: 170 },
      }),
      actionsColumn<Sub>({
        label: (s) => s.plan.displayName,
        actions: (s) => [
          {
            label: 'Manage subscription',
            href: `/admin/businesses/${id}?tab=billing&open=${s.id}`,
          },
        ],
      }),
    ],
  });

  // ── Orders and payments (server pages) ─────────────────────────────────
  type Order = AdminBusinessOrderList['data'][number];
  const orderModel = createDataTable<Order>({
    get data() {
      return orders.data?.data ?? [];
    },
    get rowCount() {
      return orders.data?.total ?? 0;
    },
    getRowId: (o) => o.id,
    mode: 'server',
    features: { pagination: { pageSizes: [20] } },
    ...ordersList.table(() => orders.data?.limit ?? 20),
    columns: [
      textColumn<Order>({
        id: 'order',
        header: 'Order',
        value: (o) => `#${o.orderNumber}`,
        sub: (o) =>
          (o.orderChannel ?? o.orderType) ? orderTypeLabel(o.orderChannel ?? o.orderType) : null,
        tag: (o) => orderException(o.status, o.paymentStatus),
        primary: true,
        def: { enableSorting: false, size: 170 },
      }),
      textColumn<Order>({
        id: 'customer',
        header: 'Customer',
        value: (o) =>
          [o.customer.initial, o.customer.phoneMasked].filter(Boolean).join(' · ') || null,
        def: { enableSorting: false, size: 170 },
      }),
      moneyColumn<Order>({
        id: 'total',
        header: 'Total',
        amount: (o) => o.total,
        currency: (o) => o.currency,
        def: { enableSorting: false, size: 140 },
      }),
      textColumn<Order>({
        id: 'placed',
        header: 'Placed',
        value: (o) => formatDateTime(o.createdAt),
        def: { enableSorting: false, size: 170 },
      }),
      actionsColumn<Order>({
        label: (o) => `order #${o.orderNumber}`,
        actions: (o) =>
          o.customer.initial || o.customer.phoneMasked || o.customer.hasDeliveryAddress
            ? [
                {
                  label: 'Reveal contact',
                  icon: 'eye',
                  onSelect: () => {
                    revealOrder = { id: o.id, number: o.orderNumber };
                    revealOpen = true;
                  },
                },
              ]
            : [],
      }),
    ],
  });

  type Payment = AdminBusinessPaymentList['data'][number];
  const paymentModel = createDataTable<Payment>({
    get data() {
      return payments.data?.data ?? [];
    },
    get rowCount() {
      return payments.data?.total ?? 0;
    },
    getRowId: (p) => p.id,
    mode: 'server',
    features: { pagination: { pageSizes: [20] } },
    ...paymentsList.table(() => payments.data?.limit ?? 20),
    columns: [
      textColumn<Payment>({
        id: 'payment',
        header: 'Payment',
        value: (p) => `${words(p.method)}${p.gatewayType ? ` · ${words(p.gatewayType)}` : ''}`,
        sub: (p) => `Order #${p.orderNumber}`,
        tag: (p) => (p.status !== 'completed' ? words(p.status) : null),
        primary: true,
        def: { enableSorting: false, size: 240 },
      }),
      moneyColumn<Payment>({
        id: 'amount',
        header: 'Amount',
        amount: (p) => p.amount,
        currency: (p) => p.currency,
        def: { enableSorting: false, size: 140 },
      }),
      textColumn<Payment>({
        id: 'date',
        header: 'Date',
        value: (p) => formatDateTime(p.processedAt ?? p.createdAt),
        def: { enableSorting: false, size: 190 },
      }),
    ],
  });

  // ── Audit ─────────────────────────────────────────────────────────────
  type PlatformRow = NonNullable<typeof platformAudit.data>['data'][number];
  const platformModel = createDataTable<PlatformRow>({
    get data() {
      return platformAudit.data?.data ?? [];
    },
    getRowId: (r) => r.id,
    columns: [
      textColumn<PlatformRow>({
        id: 'action',
        header: 'What',
        value: (r) => auditActionLabel(r.action),
        sub: (r) => r.reason ?? null,
        primary: true,
        def: { enableSorting: false },
      }),
      textColumn<PlatformRow>({
        id: 'who',
        header: 'Who',
        value: (r) => r.actorLabel ?? 'System',
        def: { enableSorting: false, size: 180 },
      }),
      textColumn<PlatformRow>({
        id: 'at',
        header: 'When',
        value: (r) => formatDateTime(r.createdAt),
        def: { enableSorting: false, size: 170 },
      }),
    ],
  });
  type TenantRow = NonNullable<typeof tenantAudit.data>['data'][number];
  const tenantModel = createDataTable<TenantRow>({
    get data() {
      return tenantAudit.data?.data ?? [];
    },
    get rowCount() {
      return tenantAudit.data?.total ?? 0;
    },
    getRowId: (l) => l.id,
    mode: 'server',
    features: { pagination: { pageSizes: [50] } },
    ...auditList.table(() => tenantAudit.data?.limit ?? 50),
    columns: [
      textColumn<TenantRow>({
        id: 'action',
        header: 'What',
        value: (l) => words(l.action),
        sub: (l) => words(l.resource),
        tag: (l) => (l.details && 'impersonatorId' in l.details ? 'Support session' : null),
        primary: true,
        def: { enableSorting: false },
      }),
      textColumn<TenantRow>({
        id: 'who',
        header: 'Who',
        value: (l) => l.user?.name ?? l.user?.email ?? 'System',
        def: { enableSorting: false, size: 200 },
      }),
      textColumn<TenantRow>({
        id: 'at',
        header: 'When',
        value: (l) => formatDateTime(l.createdAt),
        def: { enableSorting: false, size: 170 },
      }),
    ],
  });

  // ── Actions ────────────────────────────────────────────────────────────
  let statusOpen = $state(false);
  let statusTarget = $state<'active' | 'suspended'>('suspended');
  let statusReason = $state('');
  function askStatus(target: 'active' | 'suspended') {
    statusTarget = target;
    statusOpen = true;
  }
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
      .filter((u) => u.id !== b?.owner?.id && !u.banned)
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
  // A subscription row opens the drawer through the URL (`?tab=billing&open=<id>`),
  // like Subscriptions; closing it drops `open`, so the same row opens again.
  let drawerOpen = $state(false);
  let drawerId = $state<string | null>(null);
  $effect(() => {
    const open = page.url.searchParams.get('open');
    if (tab === 'billing' && open && open !== drawerId) {
      drawerId = open;
      drawerOpen = true;
    }
  });
  $effect(() => {
    if (!drawerOpen && drawerId) {
      drawerId = null;
      if (page.url.searchParams.get('open')) setUrlParams(page.url, { open: null }, true);
    }
  });
</script>

<svelte:head><title>{b?.name ?? 'Business'} · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-8">
  {#if section.current.status === 'loading'}
    <PageHeader title="Business" back={{ href: '/admin/businesses', label: 'Businesses' }} />
    <FormSkeleton rows={4} />
  {:else if section.current.status === 'error' || !b}
    <PageHeader title="Business" back={{ href: '/admin/businesses', label: 'Businesses' }} />
    <ErrorState
      level={2}
      title="Couldn’t load this business"
      message={section.current.status === 'error'
        ? section.current.error.message
        : 'Try again in a moment.'}
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    />
  {:else}
    {@const sv = businessStatusView(b.status)}
    <PageHeader title={b.name} back={{ href: '/admin/businesses', label: 'Businesses' }}>
      {#snippet leading()}<BusinessMark name={b.name} logo={b.logo} size="lg" />{/snippet}
      {#snippet status()}
        {#if b.status !== 'active'}<Badge
            tone={sv.tone === 'destructive' ? 'destructive' : 'warning'}>{sv.label}</Badge
          >{/if}
      {/snippet}
      {#snippet meta()}
        {[businessTypeLabel(b.type), planWords].join(' · ')}
        {#if b.owner}
          · Owner <a
            href="/admin/users/{b.owner.id}"
            class="font-medium text-foreground hover:underline">{b.owner.name || b.owner.email}</a
          >
        {/if}
      {/snippet}
      {#snippet actions()}
        {#if b.owner}
          <Button variant="outline" onclick={() => (impersonateOpen = true)}
            ><Icon name="eye" size={16} /> Act as owner</Button
          >
        {/if}
        {#if b.status !== 'active'}
          <Button onclick={() => askStatus('active')}
            ><Icon name="reactivate" size={16} />
            {b.status === 'deleted' ? 'Restore' : 'Activate'}</Button
          >
        {/if}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <IconButton {...props} icon="more" label="More actions" variant="outline" />
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            <DropdownMenu.Item onSelect={() => (transferOpen = true)}
              ><Icon name="transfer" size={16} /> Transfer ownership</DropdownMenu.Item
            >
            <DropdownMenu.Item onSelect={() => (guestResetOpen = true)}
              ><Icon name="refresh" size={16} /> Reset guest page branding</DropdownMenu.Item
            >
            {#if b.status === 'active'}
              <DropdownMenu.Separator />
              <DropdownMenu.Item variant="destructive" onSelect={() => askStatus('suspended')}
                ><Icon name="suspend" size={16} /> Suspend</DropdownMenu.Item
              >
            {/if}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {/snippet}
      {#snippet tabs()}<PageTabs tabs={tabsList} label="Business sections" />{/snippet}
    </PageHeader>

    {#if tab === 'overview'}
      <FactList label="About {b.name}" {facts} />
      {#if moreLine}
        <p class="-mt-4 text-xs text-muted-foreground">{moreLine}</p>
      {/if}
      <div class="grid gap-10 xl:grid-cols-2">
        <Section title="Team" count={b.businessUsers.length}>
          <DataTable model={teamModel} label="Team">
            {#snippet empty()}<PageEmpty kind="first-run" level={3} title="No members." />{/snippet}
          </DataTable>
        </Section>
        <Section title="Recent orders">
          {#snippet actions()}
            <Button variant="link" class="px-0" href="/admin/businesses/{b.id}?tab=orders"
              >All orders</Button
            >
          {/snippet}
          <DataTable model={recentModel} label="Recent orders">
            {#snippet empty()}<PageEmpty
                kind="first-run"
                level={3}
                title="No orders yet."
              />{/snippet}
          </DataTable>
        </Section>
      </div>
    {:else if tab === 'billing'}
      <Section
        title="Subscriptions"
        count={b.subscriptions.length}
        description="Newest first. Billing actions go through the payment provider and need a reason: open a row’s menu to act."
      >
        <DataTable
          model={subModel}
          label="Subscriptions, newest first"
          rowHref={(s) => `/admin/businesses/${id}?tab=billing&open=${s.id}`}
          rowLabel={(s) => s.plan.displayName}
        >
          {#snippet empty()}<PageEmpty
              kind="first-run"
              level={3}
              title="No subscription yet: the business is on Free."
            />{/snippet}
        </DataTable>
      </Section>
    {:else if tab === 'orders'}
      <Section
        title="Orders"
        count={orders.data ? count(orders.data.total) : null}
        description="Newest first. Customer details are masked; Reveal shows one order’s contact after you give a reason, and it goes on the audit log."
      >
        <DataTable
          model={orderModel}
          label="Orders, newest first"
          status={orders.isPending ? 'loading' : orders.isError && !orders.data ? 'error' : 'data'}
          onRetry={() => orders.refetch()}
          stickyFirstColumn
        >
          {#snippet empty()}<PageEmpty
              kind="first-run"
              level={3}
              title="No orders yet."
            />{/snippet}
        </DataTable>
      </Section>
    {:else if tab === 'payments'}
      <Section
        title="Payments"
        count={payments.data ? count(payments.data.total) : null}
        description="Newest first, every method."
      >
        <DataTable
          model={paymentModel}
          label="Payments, newest first"
          status={payments.isPending
            ? 'loading'
            : payments.isError && !payments.data
              ? 'error'
              : 'data'}
          onRetry={() => payments.refetch()}
          stickyFirstColumn
        >
          {#snippet empty()}<PageEmpty
              kind="first-run"
              level={3}
              title="No payments yet."
            />{/snippet}
        </DataTable>
      </Section>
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
      <Section
        title="Platform actions"
        description="What admins and the system did to this business."
      >
        <DataTable
          model={platformModel}
          label="Platform actions on this business"
          status={tableStatus(
            platformAudit.isPending
              ? 'loading'
              : platformAudit.isError && !platformAudit.data
                ? 'error'
                : 'data',
          )}
          onRetry={() => platformAudit.refetch()}
          skeletonRows={3}
        >
          {#snippet empty()}<PageEmpty
              kind="first-run"
              level={3}
              title="No platform actions on this business."
            />{/snippet}
        </DataTable>
      </Section>
      <Section
        title="The business’s own audit log"
        count={tenantAudit.data ? count(tenantAudit.data.total) : null}
        description="Newest first. Rows from a support session are marked."
      >
        <DataTable
          model={tenantModel}
          label="Business audit log, newest first"
          status={tenantAudit.isPending
            ? 'loading'
            : tenantAudit.isError && !tenantAudit.data
              ? 'error'
              : 'data'}
          onRetry={() => tenantAudit.refetch()}
        >
          {#snippet empty()}<PageEmpty kind="first-run" level={3} title="No entries." />{/snippet}
        </DataTable>
      </Section>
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
