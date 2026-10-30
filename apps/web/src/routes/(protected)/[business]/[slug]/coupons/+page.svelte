<script lang="ts">
  import {
    couponKeys,
    dateKey,
    fetchCoupons,
    toSectionState,
    type CouponList,
    type CouponStatusFilter,
    type CouponView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    PageTabs,
    TableSkeleton,
    createDataTable,
    moneyColumn,
    textColumn,
    type PageTab,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { couponsPage } from '$lib/coupons/access';
  import CouponsGate from '$lib/coupons/CouponsGate.svelte';
  import { couponStatus, ruleInWords, usesLabel, windowLabel } from '$lib/coupons/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Coupons (customers-brief §5.5): status tabs with the server's counts, one
   * hairline table of codes, the rule in words, uses and the window in the
   * business timezone. Inactive coupons (switched off) sit under All.
   *
   * UI-4e (List archetype): `PageHeader` with one New coupon (not repeated
   * by the first run) and the status tabs in its tabs slot, only the tabs
   * that hold a coupon (no row of "0"s; none at all before the first
   * coupon); the shared `DataTable` (the code opens the coupon, the status is
   * a tag only when it isn't Active, the per-customer limit is the rule's
   * sub-line); `CouponsGate` when the area is closed.
   */
  let { data }: PageProps = $props();
  const p = $derived(couponsPage(data));
  const access = $derived(data.coupons);
  const client = browserStaffClient();

  const TABS = [
    { id: 'all', label: m.common_all },
    { id: 'active', label: m.coupons_status_active },
    { id: 'scheduled', label: m.coupons_status_scheduled },
    { id: 'expired', label: m.coupons_status_expired },
    { id: 'archived', label: m.coupons_status_archived },
  ] as const;
  type TabId = (typeof TABS)[number]['id'];
  const tab = $derived<TabId>(
    TABS.find((t) => t.id === page.url.searchParams.get('status'))?.id ?? 'all',
  );
  const status = $derived<CouponStatusFilter | undefined>(tab === 'all' ? undefined : tab);

  const list = createQuery(() => ({
    queryKey: couponKeys.list(p?.businessId ?? '', status),
    queryFn: () => fetchCoupons(client, p!.businessId, status),
    enabled: !!p && !!access?.read,
    placeholderData: (prev: CouponList | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const counts = $derived(list.data?.counts);
  const section = $derived(toSectionState(list, { isEmpty: (d) => d.counts.all === 0 }));
  const tabsList = $derived<PageTab[]>(
    TABS.filter((t) => t.id === tab || t.id === 'all' || (counts?.[t.id] ?? 0) > 0).map((t) => ({
      href: t.id === 'all' ? `${p?.tenant}/coupons` : `${p?.tenant}/coupons?status=${t.id}`,
      label: t.label(),
      count: counts ? counts[t.id] : null,
      current: t.id === tab,
    })),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  const todayKey = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');

  /** The per-customer rule in words, for the rule's sub-line (null when there is none). */
  const perCustomer = (c: CouponView) => {
    const limit = c.perCustomerLimit
      ? c.perCustomerLimit === 1
        ? m.coupons_sum_once_per()
        : m.coupons_sum_per({ count: c.perCustomerLimit })
      : null;
    const first = c.firstOrderOnly ? m.coupons_first_order() : null;
    return [limit, first].filter(Boolean).join(' · ') || null;
  };
  const none = $derived(section.status === 'empty');

  const model = createDataTable<CouponView>({
    get data() {
      return list.data?.coupons ?? [];
    },
    getRowId: (c) => c.id,
    columns: [
      textColumn<CouponView>({
        id: 'code',
        header: m.coupons_code(),
        value: (c) => c.code,
        sub: (c) => c.description || null,
        tag: (c) => (c.status === 'active' ? null : couponStatus(c.status).label),
        primary: true,
        def: { enableSorting: false, size: 240 },
      }),
      textColumn<CouponView>({
        id: 'rule',
        header: m.coupons_col_rule(),
        value: (c) => ruleInWords(c, p!.currency),
        sub: perCustomer,
        def: { enableSorting: false },
      }),
      moneyColumn<CouponView>({
        id: 'min',
        header: m.coupons_col_min(),
        amount: (c) => c.minOrderValue,
        currency: () => p!.currency,
        def: { enableSorting: false, meta: { hideOnMobile: true } },
      }),
      textColumn<CouponView>({
        id: 'uses',
        header: m.coupons_col_uses(),
        // Zero uses with no cap is quiet ("—"), like every zero in a table.
        value: (c) => (c.totalRedemptionLimit || c.redemptionCount ? usesLabel(c) : null),
        def: { enableSorting: false, meta: { numeric: true } },
      }),
      textColumn<CouponView>({
        id: 'window',
        header: m.coupons_col_window(),
        value: (c) => windowLabel(c, p!.timezone, todayKey),
        def: { enableSorting: false, meta: { hideOnMobile: true } },
      }),
    ],
  });
  const emptyTab: Record<TabId, () => string> = {
    all: m.coupons_empty_all,
    active: m.coupons_empty_active,
    scheduled: m.coupons_empty_scheduled,
    expired: m.coupons_empty_expired,
    archived: m.coupons_empty_archived,
  };
</script>

<svelte:head
  ><title
    >{p
      ? m.coupons_head({ page: m.coupons_title(), business: p.businessName })
      : m.coupons_title()}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <PageHeader title={m.coupons_title()} description={m.coupons_list_lead()}>
      {#snippet actions()}
        {#if access.read && access.create && !none}
          <Button href={`${p.tenant}/coupons/new`}
            ><Icon name="plus" size={16} />{m.coupons_new()}</Button
          >
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if access.read && !none && tabsList.length > 1}
          <PageTabs label={m.coupons_status_tabs()} tabs={tabsList} />
        {/if}
      {/snippet}
    </PageHeader>

    {#if !access.read}
      <CouponsGate page={p} {access} />
    {:else}
      {#if access.graceReadOnly}
        <Alert tone="warning" title={m.coupons_read_only_title()}>
          {m.coupons_read_only_body()}
        </Alert>
      {/if}
      <SectionView
        state={section}
        noun={m.coupons_noun_coupons()}
        featureLabel={m.coupons_title()}
        {featureHref}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
      >
        {#snippet loading()}
          <TableSkeleton
            label={m.coupons_list_caption()}
            headers={[
              m.coupons_code(),
              m.coupons_col_rule(),
              m.coupons_col_min(),
              m.coupons_col_uses(),
              m.coupons_col_window(),
            ]}
            rows={5}
            subLine
          />
        {/snippet}
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            level={2}
            icon="coupons"
            title={m.coupons_empty_title()}
            description={m.coupons_empty_body()}
            action={access.create
              ? { label: m.coupons_new(), href: `${p.tenant}/coupons/new`, icon: 'plus' }
              : null}
          />
        {/snippet}
        {#snippet data(d)}
          {#if d.coupons.length === 0}
            <PageEmpty
              kind="filtered"
              title={emptyTab[tab]()}
              onClear={() => goto(`${p.tenant}/coupons`)}
            />
          {:else}
            <DataTable
              {model}
              label={m.coupons_list_caption()}
              rowHref={(c) => `${p.tenant}/coupons/${c.id}`}
            />
          {/if}
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}
