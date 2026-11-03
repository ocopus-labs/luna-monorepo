<script lang="ts">
  import {
    adminConsoleKeys,
    fetchAdminPlans,
    formatCount,
    formatMoney,
    planLimitText,
    type AdminPlan,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Icon,
    IconButton,
    PageEmpty,
    PageHeader,
    countColumn,
    createDataTable,
    textColumn,
  } from '@ocopus/ui';
  import { TIER_LABELS, planSlugToTier } from '@ocopus/domain/browser';
  import { listFreshness, listMeta, updatedWords } from '$lib/admin/list/freshness.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa08 Plans (platform-admin §15.1, D22; UI-4g List): every plan and
   * version with its price, per-business limits and subscribers, in the
   * server's order (a handful of rows, no paging). A plan people are on has
   * its price, product and limits frozen (the lock); a change is a new
   * version.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const plans = createQuery(() => ({
    queryKey: adminConsoleKeys.plans(),
    queryFn: () => fetchAdminPlans(client),
    ...listFreshness,
  }));
  const section = sectionState(
    () => plans,
    () => ({ isEmpty: (r) => r.length === 0 }),
  );
  const updated = updatedWords(() => plans.dataUpdatedAt);
  const metaLine = $derived(
    listMeta({
      total: plans.data?.length,
      noun: ['plan', 'plans'],
      filtered: false,
      updated: updated.words,
    }),
  );

  const price = (amount: string, currency: string) =>
    formatMoney(amount, currency, { trimZeroFraction: true });
  const isFree = (p: AdminPlan) => planSlugToTier(p.slug) === 'FREE';
  /** A paid tier priced 0: custom pricing, sold by talking to us. */
  const contactSales = (p: AdminPlan) => !isFree(p) && Number(p.priceMonthly) === 0;

  /** "Unlimited team members", "5 team members", "Not included". */
  const limitWords = (n: number, unit: string) =>
    n < 0 ? `Unlimited ${unit}` : planLimitText(n, unit);

  function planSub(p: AdminPlan): string {
    return [
      `${TIER_LABELS[planSlugToTier(p.slug)]} tier`,
      p.version > 1 ? `version ${p.version}` : null,
      p.isPublic ? null : 'private',
      p.frozen ? 'locked' : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  /** Exceptions only: archived, or a paid plan nobody can buy yet. */
  function planTag(p: AdminPlan): string | null {
    if (p.status === 'archived') return 'Archived';
    if (!p.dodoProductId && !isFree(p) && !contactSales(p)) return 'No payment product';
    return null;
  }

  const rows = $derived(plans.data ?? []);
  const model = createDataTable<AdminPlan>({
    get data() {
      return rows;
    },
    getRowId: (p) => p.id,
    columns: [
      textColumn<AdminPlan>({
        id: 'plan',
        header: 'Plan',
        value: (p) => p.displayName,
        sub: planSub,
        tag: planTag,
        primary: true,
        def: { size: 300 },
      }),
      textColumn<AdminPlan>({
        id: 'price',
        header: 'Price a month',
        value: (p) =>
          isFree(p) ? 'Free' : contactSales(p) ? 'Custom' : price(p.priceMonthly, p.currency),
        sub: (p) =>
          p.priceYearly && Number(p.priceYearly) > 0
            ? `${price(p.priceYearly, p.currency)} a year`
            : null,
        def: { size: 150, meta: { numeric: true } },
      }),
      textColumn<AdminPlan>({
        id: 'limits',
        header: 'Limits per business',
        value: (p) => limitWords(p.maxTeamMembers, 'team members'),
        sub: (p) =>
          p.maxOrdersPerMonth < 0
            ? 'Unlimited bills'
            : `${planLimitText(p.maxOrdersPerMonth, 'bills')} a month`,
        def: { size: 210 },
      }),
      countColumn<AdminPlan>({
        id: 'subscribers',
        header: 'Subscribers',
        count: (p) => p.liveSubscribers,
        sub: (p) =>
          p.scheduledSubscribers > 0 ? `+${formatCount(p.scheduledSubscribers)} scheduled` : null,
        def: { size: 130 },
      }),
    ],
  });
</script>

<svelte:head><title>Plans · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title="Plans"
    description="Prices are per business, per month, before GST. A plan with subscribers is locked: create a new version and move people with Change plan."
  >
    {#snippet meta()}{metaLine}{/snippet}
    {#snippet actions()}
      <IconButton
        icon="refresh"
        label={plans.isFetching ? 'Refreshing' : 'Refresh'}
        variant="ghost"
        size="md"
        disabled={plans.isFetching}
        onclick={() => plans.refetch()}
      />
      <!-- First run: the empty state carries New plan, not the header. -->
      {#if section.current.status !== 'empty'}
        <Button href="/admin/plans/new"><Icon name="plus" size={16} /> New plan</Button>
      {/if}
    {/snippet}
  </PageHeader>

  <DataTable
    {model}
    label="Plans"
    status={tableStatus(section.current.status)}
    errorMessage="Couldn’t load the plans. Owners can still subscribe."
    onRetry={() => plans.refetch()}
    retrying={plans.isFetching}
    rowHref={(p) => `/admin/plans/${p.id}`}
    rowLabel={(p) => p.displayName}
    stickyFirstColumn
    skeletonRows={4}
  >
    {#snippet empty()}
      <PageEmpty
        kind="first-run"
        icon="tag"
        title="No plans yet"
        description="Create the plans owners can choose from. Each one needs a payment product before it can be sold."
        action={{ label: 'New plan', href: '/admin/plans/new', icon: 'plus' }}
      />
    {/snippet}
  </DataTable>
</div>
