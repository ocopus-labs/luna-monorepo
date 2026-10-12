<script lang="ts">
  import { billingKeys, fetchAccountBilling, type AccountBillingRow } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { BUSINESS_TYPE_CONFIG, type BusinessType } from '@ocopus/domain/browser';
  import { Alert, Button, EmptyState, ErrorState, Icon, Skeleton, StatusBadge } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import MovePlanDialog from '$lib/billing/MovePlanDialog.svelte';
  import { accountRowView, trialLine } from '$lib/billing/account-rows';
  import { billingDate } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';

  /**
   * Plan and billing, account level (platform-admin §3.8, pa21): one divided
   * row per business the user owns, each with its own plan, status, next
   * date and monthly price, and Manage into that business's billing. Above
   * the rows the trial line and, during the migration, the comp notice.
   * There is no account total: each business is billed on its own.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const account = createQuery(() => ({
    queryKey: billingKeys.account(),
    queryFn: () => fetchAccountBilling(client),
    staleTime: 0,
    refetchOnWindowFocus: true,
  }));
  const section = sectionState(
    () => account,
    () => ({ isEmpty: (a) => a.businesses.length === 0 }),
  );

  const typeLabel = (type: string) =>
    BUSINESS_TYPE_CONFIG[type as BusinessType]?.label ?? type.replace(/_/g, ' ');
  const manageHref = (row: AccountBillingRow) =>
    `${tenantBase(row.type, row.slug)}/settings/billing`;

  let moveOpen = $state(false);
  const trial = $derived(account.data ? trialLine(account.data.trial) : null);
  const migration = $derived(account.data?.migration ?? null);
</script>

<svelte:head><title>Plan and billing · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Plan and billing"
    lead="Each business you own has its own plan and is billed on its own. Prices are in Indian rupees."
  />

  {#if section.current.status === 'loading'}
    <div aria-busy="true" aria-label="Loading your businesses" class="flex flex-col gap-6">
      <Skeleton class="h-4 w-72 max-w-full" />
      <ul class="flex flex-col divide-y border-y">
        {#each [0, 1, 2] as i (i)}
          <li
            class="grid items-center gap-4 py-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_10rem_7rem_6rem]"
          >
            <div class="flex items-center gap-3">
              <Skeleton class="size-10 rounded-xl" />
              <div class="flex flex-col gap-1.5">
                <Skeleton class="h-4 w-36" /><Skeleton class="h-3 w-20" />
              </div>
            </div>
            <Skeleton class="h-6 w-32 rounded-full" />
            <Skeleton class="h-4 w-24" />
            <Skeleton class="h-4 w-20" />
            <Skeleton class="h-11 w-24 rounded-lg" />
          </li>
        {/each}
      </ul>
    </div>
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load your plans"
      message={section.current.error.message}
      onRetry={() => account.refetch()}
      retrying={account.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <EmptyState
      align="start"
      level={2}
      icon="businesses"
      title="You don’t own a business yet"
      description={trial?.available
        ? `${trial.text} Plans are chosen per business, after you create one.`
        : 'Plans are chosen per business. Create one to pick its plan.'}
    >
      {#snippet actions()}
        <Button href="/business/setup">Create a business <Icon name="arrow-right" /></Button>
      {/snippet}
    </EmptyState>
  {:else if account.data}
    {@const data = account.data}
    <div class="flex flex-col gap-6">
      {#if migration}
        <Alert tone="info" title="Your {migration.planName} plan now belongs to one business">
          {migration.primaryBusinessName} keeps {migration.planName} and its billing. Your other
          {migration.compBusinesses === 1
            ? 'business stays'
            : `${migration.compBusinesses} businesses stay`}
          on {migration.planName} for free until {billingDate(migration.compUntil)}; choose a plan
          for {migration.compBusinesses === 1 ? 'it' : 'each'} before then.
          {#snippet actions()}
            {#if migration.canMove}
              <Button size="sm" variant="outline" onclick={() => (moveOpen = true)}
                >Move this plan to…</Button
              >
            {/if}
          {/snippet}
        </Alert>
      {/if}

      {#if trial}
        <p class="flex items-start gap-2.5 text-sm text-foreground" data-testid="trial-line">
          <Icon
            name={trial.available ? 'surprise' : 'history'}
            size={20}
            class="shrink-0 {trial.available ? 'text-primary' : 'text-muted-foreground'}"
          />
          <span><span class="font-medium">Your free trial:</span> {trial.text}</span>
        </p>
      {/if}

      <div class="flex flex-col">
        <div
          class="hidden gap-4 border-b pb-2 text-xs font-medium text-muted-foreground md:grid md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_10rem_7rem_6rem]"
          aria-hidden="true"
        >
          <span>Business</span><span>Plan</span><span>Renews or ends</span><span class="text-right"
            >A month</span
          ><span></span>
        </div>
        <ul class="flex flex-col divide-y border-b md:border-t-0" aria-label="Your businesses">
          {#each data.businesses as row (row.businessId)}
            {@const view = accountRowView(row)}
            <li
              class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 py-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_10rem_7rem_6rem]"
            >
              <div class="flex min-w-0 items-center gap-3">
                <span
                  class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"
                  aria-hidden="true"><Icon name={view.icon} size={20} /></span
                >
                <div class="flex min-w-0 flex-col">
                  <span class="truncate text-sm font-medium text-foreground">{row.name}</span>
                  <span class="text-xs text-muted-foreground">{typeLabel(row.type)}</span>
                </div>
              </div>
              <div
                class="col-span-2 col-start-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 md:col-span-1 md:col-start-2"
              >
                <span class="text-sm font-medium text-foreground">{row.plan.displayName}</span>
                {#if view.status.label !== row.plan.displayName}<StatusBadge
                    tone={view.status.tone}
                    label={view.status.label}
                  />{/if}
                {#if view.pending}<span class="w-full text-xs text-muted-foreground"
                    >{view.pending}</span
                  >{/if}
              </div>
              <div class="col-start-1 text-sm md:col-start-3">
                {#if view.next}
                  <span
                    class="text-muted-foreground {view.next.label === 'Renews' ? 'md:sr-only' : ''}"
                    >{`${view.next.label} `}</span
                  ><span class="text-foreground tabular-nums">{view.next.date}</span>
                {:else}
                  <span class="text-muted-foreground">No renewal</span>
                {/if}
              </div>
              <div
                class="col-start-2 row-start-3 text-right text-sm font-medium text-foreground tabular-nums md:col-start-4 md:row-start-1"
              >
                {view.price}
              </div>
              <div class="col-start-2 row-start-1 justify-self-end md:col-start-5">
                <Button href={manageHref(row)} variant="outline" size="sm" class="min-h-11"
                  >Manage<span class="sr-only"> {row.name}</span></Button
                >
              </div>
            </li>
          {/each}
        </ul>
      </div>
    </div>

    {#if migration?.canMove}
      <MovePlanDialog
        bind:open={moveOpen}
        {client}
        planName={migration.planName}
        primaryBusinessId={migration.primaryBusinessId}
        businesses={data.businesses}
        onMoved={() => account.refetch()}
      />
    {/if}
  {/if}
</div>
