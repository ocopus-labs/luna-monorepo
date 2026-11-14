<script lang="ts">
  import { billingKeys, fetchAccountBilling, type AccountBillingRow } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DataTable,
    ErrorState,
    Icon,
    PageEmpty,
    PageHeader,
    Skeleton,
    StatusBadge,
    actionsColumn,
    createDataTable,
    renderSnippet,
    type ColumnDef,
  } from '@ocopus/ui';
  import MovePlanDialog from '$lib/billing/MovePlanDialog.svelte';
  import { accountRowView, trialLine } from '$lib/billing/account-rows';
  import { billingDate } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import { businessTypeLabel } from '$lib/settings/feature-labels';
  import { m } from '@ocopus/i18n/messages';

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

  const typeLabel = (type: string) => businessTypeLabel(type);
  const manageHref = (row: AccountBillingRow) =>
    `${tenantBase(row.type, row.slug)}/settings/billing`;

  let moveOpen = $state(false);
  const trial = $derived(
    account.data ? trialLine(account.data.trial, account.data.businesses) : null,
  );
  const migration = $derived(account.data?.migration ?? null);

  type BillingRow = NonNullable<typeof account.data>['businesses'][number];
  const columns = $derived<ColumnDef<BillingRow>[]>([
    {
      id: 'name',
      accessorFn: (r) => r.name,
      header: m.billing_move_business(),
      meta: { primary: true, label: m.billing_move_business() },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'plan',
      accessorFn: (r) => r.plan.displayName,
      header: m.billing_dash_col_plan(),
      meta: { label: m.billing_dash_col_plan() },
      cell: ({ row }) => renderSnippet(planCell, row.original),
    },
    // No row renews or ends: a column of dashes is dead (archetypes §4).
    ...((account.data?.businesses ?? []).some((r) => accountRowView(r).next)
      ? [
          {
            id: 'renews',
            header: m.billing_dash_col_renews(),
            enableSorting: false,
            meta: { label: m.billing_dash_col_renews() },
            cell: ({ row }: { row: { original: BillingRow } }) =>
              renderSnippet(renewsCell, row.original),
          } satisfies ColumnDef<BillingRow>,
        ]
      : []),
    {
      id: 'month',
      header: m.billing_dash_col_month(),
      enableSorting: false,
      meta: { numeric: true, label: m.billing_dash_col_month() },
      cell: ({ row }) => accountRowView(row.original).price,
    },
    actionsColumn<BillingRow>({
      label: (r) => r.name,
      actions: (r) => [{ label: m.billing_dash_manage(), href: manageHref(r), icon: 'billing' }],
    }),
  ]);
  const table = createDataTable<BillingRow>({
    get data() {
      return account.data?.businesses ?? [];
    },
    get columns() {
      return columns;
    },
    getRowId: (r) => r.businessId,
  });
</script>

{#snippet nameCell(row: BillingRow)}
  {@const view = accountRowView(row)}
  <a
    href={manageHref(row)}
    class="flex min-h-11 min-w-0 items-center gap-3 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-ring"
  >
    <span
      class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"
      aria-hidden="true"><Icon name={view.icon} size={20} /></span
    >
    <span class="flex min-w-0 flex-col">
      <span class="truncate text-sm font-medium text-foreground">{row.name}</span>
      <span class="text-xs text-muted-foreground">{typeLabel(row.type)}</span>
    </span>
  </a>
{/snippet}

{#snippet planCell(row: BillingRow)}
  {@const view = accountRowView(row)}
  <span class="flex min-w-0 flex-col gap-0.5">
    <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span class="text-sm font-medium text-foreground">{row.plan.displayName}</span>
      {#if view.status.label !== row.plan.displayName && view.status.label !== view.price}<StatusBadge
          tone={view.status.tone}
          label={view.status.label}
        />{/if}
    </span>
    {#if view.pending}<span class="text-xs text-muted-foreground">{view.pending}</span>{/if}
  </span>
{/snippet}

{#snippet renewsCell(row: BillingRow)}
  {@const view = accountRowView(row)}
  {#if view.next}
    <span class="text-sm whitespace-nowrap"
      ><span class="text-muted-foreground">{`${view.next.label} `}</span><span
        class="text-foreground tabular-nums">{view.next.date}</span
      ></span
    >
  {:else}
    <span class="text-sm text-muted-foreground" title={m.billing_dash_no_renewal()}>—</span>
  {/if}
{/snippet}

<svelte:head><title>{m.billing_page_title()} · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    class="pb-8 sm:pb-10"
    title={m.billing_page_title()}
    description={m.billing_dash_lead()}
  />

  {#if section.current.status === 'loading'}
    <div aria-busy="true" aria-label={m.billing_dash_loading()} class="flex flex-col gap-6">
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
      title={m.billing_dash_error()}
      message={section.current.error.message}
      onRetry={() => account.refetch()}
      retrying={account.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <PageEmpty
      kind="first-run"
      icon="businesses"
      title={m.billing_dash_empty()}
      description={trial?.available
        ? m.billing_dash_empty_trial({ trial: trial.text })
        : m.billing_dash_empty_desc()}
      action={{ label: m.billing_dash_create(), href: '/business/setup', icon: 'arrow-right' }}
    />
  {:else if account.data}
    {@const data = account.data}
    <div class="flex flex-col gap-6">
      {#if migration}
        <Alert tone="info" title={m.billing_dash_migration_title({ plan: migration.planName })}>
          {m.billing_dash_migration_body({
            count: migration.compBusinesses,
            primary: migration.primaryBusinessName,
            plan: migration.planName,
            date: billingDate(migration.compUntil),
          })}
          {#snippet actions()}
            {#if migration.canMove}
              <Button size="sm" variant="outline" onclick={() => (moveOpen = true)}
                >{m.billing_dash_move()}</Button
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
          <span><span class="font-medium">{m.billing_dash_trial_label()}</span> {trial.text}</span>
        </p>
      {/if}

      <DataTable model={table} label={m.billing_dash_your_businesses()} stickyFirstColumn />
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
