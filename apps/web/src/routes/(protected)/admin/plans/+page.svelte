<script lang="ts">
  import {
    adminConsoleKeys,
    fetchAdminPlans,
    formatMoney,
    planLimitText,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { Badge, Button, EmptyState, ErrorState, Icon, StatusBadge, Table } from '@ocopus/ui';
  import { TIER_LABELS, planSlugToTier } from '@ocopus/domain';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import UpdatedStamp from '$lib/admin/list/UpdatedStamp.svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa08 Plans (platform-admin §15.1, D22): every plan and version with its
   * price, per-business limits and subscribers. A plan people are on has its
   * price, product and limits frozen (the lock); a change is a new version.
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
  const fmt = new Intl.NumberFormat('en-IN');
  const list = (amount: string, currency: string) =>
    formatMoney(amount, currency, { trimZeroFraction: true });
  /** A paid tier priced 0: custom pricing, sold by talking to us. */
  const contactSales = (p: { slug: string; priceMonthly: string }) =>
    planSlugToTier(p.slug) !== 'FREE' && Number(p.priceMonthly) === 0;
</script>

<svelte:head><title>Plans · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Plans"
    lead="Prices are per business, per month, before GST. A plan with subscribers can’t change its price, product or limits: create a new version and move people with Change plan."
  >
    {#snippet actions()}
      <UpdatedStamp
        updatedAt={plans.dataUpdatedAt}
        fetching={plans.isFetching}
        onRefresh={() => plans.refetch()}
      />
      <Button href="/admin/plans/new"><Icon name="plus" /> New plan</Button>
    {/snippet}
  </PageHeader>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading plans"
      headers={['Plan', 'Tier', 'Price', 'Team', 'Bills', 'Subscribers', 'Listing']}
      rows={4}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the plans"
      message={section.current.error.message}
      onRetry={() => plans.refetch()}
      retrying={plans.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <EmptyState align="start" level={2} icon="tag" title="No plans yet" />
  {:else if plans.data}
    <Table.Root label="Plans" rowNavigation>
      <Table.Header>
        <tr class="border-b">
          <Table.Head>Plan</Table.Head>
          <Table.Head>Tier</Table.Head>
          <Table.Head numeric>Price / month</Table.Head>
          <Table.Head>Team members</Table.Head>
          <Table.Head>Bills / month</Table.Head>
          <Table.Head numeric>Subscribers</Table.Head>
          <Table.Head>Listing</Table.Head>
          <Table.Head>Payment product</Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {#each plans.data as p (p.id)}
          <Table.Row>
            <Table.Cell class="h-14 py-2">
              <div class="flex items-center gap-2">
                <a
                  href="/admin/plans/{p.id}"
                  class="inline-flex min-h-11 items-center text-sm font-medium text-foreground hover:underline"
                  data-row-primary>{p.displayName}</a
                >
                {#if p.version > 1}<Badge tone="outline">v{p.version}</Badge>{/if}
                {#if p.frozen}<Icon name="lock" size={16} class="text-muted-foreground" /><span
                    class="sr-only">Price and limits frozen</span
                  >{/if}
              </div>
              <span class="font-mono text-xs text-muted-foreground">{p.slug}</span>
            </Table.Cell>
            <Table.Cell><Badge tone="neutral">{TIER_LABELS[planSlugToTier(p.slug)]}</Badge></Table.Cell>
            <Table.Cell numeric class="text-sm font-medium">
              {#if planSlugToTier(p.slug) === 'FREE'}Free{:else if contactSales(p)}Custom{:else}{list(
                  p.priceMonthly,
                  p.currency,
                )}{/if}
              {#if p.priceYearly && Number(p.priceYearly) > 0}<span
                  class="block text-xs font-normal text-muted-foreground"
                  >{list(p.priceYearly, p.currency)} a year</span
                >{/if}
            </Table.Cell>
            <Table.Cell class="text-sm">{planLimitText(p.maxTeamMembers, 'members')}</Table.Cell>
            <Table.Cell class="text-sm">{planLimitText(p.maxOrdersPerMonth, 'bills')}</Table.Cell>
            <Table.Cell numeric class="text-sm tabular-nums">
              {fmt.format(p.liveSubscribers)}
              {#if p.scheduledSubscribers > 0}<span class="block text-xs text-muted-foreground"
                  >+{fmt.format(p.scheduledSubscribers)} scheduled</span
                >{/if}
            </Table.Cell>
            <Table.Cell>
              {#if p.status === 'archived'}<StatusBadge
                  tone="neutral"
                  label="Archived"
                />{:else if p.isPublic}<StatusBadge
                  tone="success"
                  label="Public"
                />{:else}<StatusBadge tone="info" label="Private" />{/if}
            </Table.Cell>
            <Table.Cell class="text-xs text-muted-foreground">
              {#if p.dodoProductId}<span class="font-mono">{p.dodoProductId}</span
                >{:else if planSlugToTier(p.slug) === 'FREE'}—{:else if contactSales(p)}Not sold
                online{:else}<span class="text-warning"
                  >None yet</span
                >{/if}
            </Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
  {/if}
</div>
