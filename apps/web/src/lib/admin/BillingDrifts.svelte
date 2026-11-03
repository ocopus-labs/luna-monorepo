<script lang="ts">
  import {
    DRIFT_FIELD_LABEL,
    acknowledgeBillingDrift,
    adminRevenueKeys,
    fetchBillingDrifts,
    formatDateTime,
    formatMoney,
    invalidateAdmin,
    runBillingReconcile,
    toPresentedError,
    type BillingDriftList,
    type BillingDriftListParams,
    type BillingDriftRow,
    UserInputError,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Field,
    Icon,
    PageEmpty,
    Section,
    SegmentedControl,
    Select,
    Textarea,
    actionsColumn,
    createDataTable,
    textColumn,
    toast,
  } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import AdminFilters from './list/AdminFilters.svelte';
  import { listFreshness, livePoll, pageVisibility } from './list/freshness.svelte';
  import { AdminList } from './list/list-state.svelte';
  import { tableStatus } from './list/table-status';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * The daily billing reconcile's findings (platform-admin §5, phase C;
   * UI-4g Section + DataTable): where a subscription row and the payment
   * provider disagree, or the MRR ledger and the row do.
   * Open findings by last sighting, newest first (resolved ones by when they
   * were closed), polled every 30 s while the tab is visible; the server
   * filters by field, last-seen day (IST) and business name or Dodo id. Its
   * URL keys are prefixed (`drift_…`) because it shares the revenue page.
   * Nothing here changes billing: the admin fixes the row with the
   * subscription actions, then acknowledges the finding with what they did.
   */
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const visibility = pageVisibility();

  const list = new AdminList({
    prefix: 'drift',
    facets: { status: ['open', 'resolved'], field: Object.keys(DRIFT_FIELD_LABEL) },
    sortKeys: ['lastSeenAt', 'firstSeenAt', 'resolvedAt'],
    defaultSort: 'lastSeenAt',
    defaultSortFor: (f) => (f.status === 'resolved' ? 'resolvedAt' : 'lastSeenAt'),
    dates: true,
    search: true,
  });
  const resolved = $derived(list.view.facets.status === 'resolved');
  const query = $derived(list.params as BillingDriftListParams);

  const drifts = createQuery(() => ({
    queryKey: adminRevenueKeys.drifts(query),
    queryFn: () => fetchBillingDrifts(client, query),
    ...listFreshness,
    ...livePoll(visibility.visible),
    placeholderData: (previous: BillingDriftList | undefined) => previous,
  }));
  $effect(() => {
    if (drifts.data && !drifts.isPlaceholderData) list.remember(drifts.data.asOf);
  });
  const section = sectionState(
    () => drifts,
    () => ({ isEmpty: (d) => d.data.length === 0 }),
  );
  function refresh() {
    list.release();
    void drifts.refetch();
  }

  const fieldOptions = [
    { value: '', label: 'Any field' },
    ...Object.entries(DRIFT_FIELD_LABEL).map(([value, label]) => ({ value, label })),
  ];
  const stateOptions = [
    { value: 'open', label: 'Open' },
    { value: 'resolved', label: 'Resolved' },
  ];

  let running = $state(false);
  async function runNow() {
    running = true;
    try {
      const r = await runBillingReconcile(client);
      toast.success('Check finished', {
        description: `${r.checked} checked${r.skipped ? `, ${r.skipped} couldn’t be reached` : ''}. ${r.drifts} open, ${r.cleared} cleared.`,
      });
      await invalidateAdmin(queryClient);
    } catch (error) {
      toast.error('Couldn’t run the check', { description: toPresentedError(error).message });
    } finally {
      running = false;
    }
  }

  let target = $state<BillingDriftRow | null>(null);
  let open = $state(false);
  let reason = $state('');
  function ask(row: BillingDriftRow) {
    target = row;
    reason = '';
    open = true;
  }
  const reasonError = $derived(
    reason.trim().length < 3 ? 'Say what you did, in a few words.' : null,
  );
  async function acknowledge() {
    if (!target) return;
    if (reasonError) throw new UserInputError(reasonError);
    // A failure stays in the dialog (ConfirmDialog shows it inline).
    await acknowledgeBillingDrift(client, target.id, reason.trim());
    toast.success('Finding closed');
    await invalidateAdmin(queryClient);
  }

  /** A finding's value as people read it (booleans and instants are worded). */
  function shown(r: BillingDriftRow, value: string | null): string {
    if (value === null) return '—';
    if (r.field === 'cancel_at_period_end')
      return value === 'true' ? 'Cancels at period end' : 'Renews';
    if (r.field === 'period_end' && !Number.isNaN(Date.parse(value))) return formatDateTime(value);
    if (r.field === 'amount' || r.field === 'ledger_mrr') {
      const [cur, amount] = value.split(' ');
      if (cur && amount) return formatMoney(amount, cur);
    }
    return value;
  }
  const ours = (r: BillingDriftRow) => shown(r, r.ours);
  const theirs = (r: BillingDriftRow) =>
    r.field === 'ledger_mrr' ? `Ledger: ${shown(r, r.theirs)}` : shown(r, r.theirs);
  // Nothing open and no filter: the filters would only filter nothing.
  const nothingYet = $derived(
    !resolved && list.view.activeFilters === 0 && drifts.data?.total === 0,
  );
  const RESOLUTION_WORDS: Record<string, string> = {
    acknowledged: 'Acknowledged by an admin',
    cleared: 'Cleared by the next check',
    auto_cleared: 'Cleared by the next check',
  };
  const PAGE = 25;
  const bound = list.table(PAGE);
  const model = createDataTable<BillingDriftRow>({
    get data() {
      return drifts.data?.data ?? [];
    },
    get rowCount() {
      return drifts.data?.total ?? 0;
    },
    getRowId: (r) => r.id,
    mode: 'server',
    features: { sorting: true, pagination: { pageSizes: [PAGE] } },
    onStateChange: bound.onStateChange,
    columns: [
      textColumn<BillingDriftRow>({
        id: 'business',
        header: 'Business',
        value: (r) => (r.businessId ? (r.businessName ?? 'Unnamed business') : 'No business'),
        sub: (r) => DRIFT_FIELD_LABEL[r.field] ?? 'Other difference',
        primary: true,
        def: { enableSorting: false, size: 240 },
      }),
      textColumn<BillingDriftRow>({
        id: 'ours',
        header: 'Our record',
        value: ours,
        def: { enableSorting: false, size: 170 },
      }),
      textColumn<BillingDriftRow>({
        id: 'theirs',
        header: 'Provider says',
        value: theirs,
        def: { enableSorting: false, size: 170 },
      }),
      textColumn<BillingDriftRow>({
        id: 'firstSeenAt',
        header: 'First seen',
        value: (r) => formatDateTime(r.firstSeenAt),
        def: { enableSorting: list.sortable('firstSeenAt'), sortDescFirst: true, size: 150 },
      }),
      textColumn<BillingDriftRow>({
        id: 'lastSeenAt',
        header: 'Last seen',
        value: (r) => formatDateTime(r.lastSeenAt),
        def: { enableSorting: true, sortDescFirst: true, size: 150 },
      }),
      textColumn<BillingDriftRow>({
        id: 'resolvedAt',
        header: 'Resolved',
        value: (r) => (r.resolvedAt ? formatDateTime(r.resolvedAt) : null),
        sub: (r) => (r.resolution ? (RESOLUTION_WORDS[r.resolution] ?? 'Closed') : null),
        def: { enableSorting: true, sortDescFirst: true, size: 150 },
      }),
      actionsColumn<BillingDriftRow>({
        label: (r) => r.businessName ?? 'this finding',
        actions: (r) => [
          ...(r.businessId
            ? [{ label: 'Open billing', href: `/admin/businesses/${r.businessId}?tab=billing` }]
            : []),
          ...(!r.resolvedAt ? [{ label: 'Acknowledge', onSelect: () => ask(r) }] : []),
        ],
      }),
    ],
    state: {
      get sorting() {
        return bound.state.sorting!;
      },
      get pagination() {
        return bound.state.pagination!;
      },
      get columnVisibility() {
        return { lastSeenAt: !resolved, resolvedAt: resolved };
      },
    },
  });
</script>

<Section
  title="Billing reconcile"
  count={drifts.data?.total ? drifts.data.total : null}
  description={`Every night at 03:30 IST each paid subscription is read back from the payment provider${drifts.data?.lastRunAt ? `; last run ${formatDateTime(drifts.data.lastRunAt)}` : ''}. Nothing is changed automatically.`}
>
  {#snippet actions()}
    <Button variant="outline" onclick={runNow} loading={running}>
      <Icon name="refresh" size={16} /> Run check now
    </Button>
  {/snippet}
  <div class="flex flex-col gap-4">
    {#if !nothingYet}
      <AdminFilters
        {list}
        label="Search reconcile findings"
        searchPlaceholder="Business or subscription id"
        dateLabel="Last seen"
        fetching={drifts.isFetching}
        onRefresh={refresh}
      >
        {#snippet filters()}
          <SegmentedControl
            aria-label="State"
            options={stateOptions}
            value={resolved ? 'resolved' : 'open'}
            onValueChange={(v) => list.set({ status: v === 'resolved' ? 'resolved' : null })}
          />
          <Select
            class="w-48"
            aria-label="What differs"
            options={fieldOptions}
            value={list.view.facets.field ?? ''}
            onValueChange={(v) => list.set({ field: v || null })}
          />
        {/snippet}
      </AdminFilters>
    {/if}
    <DataTable
      {model}
      label={resolved ? 'Resolved reconcile findings' : 'Open reconcile findings'}
      status={tableStatus(section.current.status)}
      errorMessage="Couldn’t load the findings. Billing is unchanged."
      onRetry={() => drifts.refetch()}
      retrying={drifts.isFetching}
      skeletonRows={3}
    >
      {#snippet empty()}
        {#if list.view.activeFilters > (resolved ? 1 : 0)}
          <PageEmpty
            kind="filtered"
            title="No findings match these filters"
            onClear={() => list.reset()}
            level={3}
          />
        {:else if resolved}
          <p class="border-y py-4 text-sm text-muted-foreground">
            No finding has been resolved yet.
          </p>
        {:else}
          <p class="flex items-center gap-2 border-y py-4 text-sm text-muted-foreground">
            <Icon name="check-circle" size={16} class="text-success" /> Our records and the payment provider
            agree.
          </p>
        {/if}
      {/snippet}
    </DataTable>
  </div>
</Section>

<ConfirmDialog
  bind:open
  title="Acknowledge this finding"
  description="Fix the subscription first (change plan, cancel or extend), or confirm the provider is right and its webhook will follow. This only closes the note; it changes no billing."
  confirmLabel="Acknowledge"
  onConfirm={acknowledge}
>
  <Field.Root required invalid={!!reason && !!reasonError}>
    <Field.Label>What you did</Field.Label>
    <Textarea bind:value={reason} rows={3} maxlength={500} />
    {#if reason && reasonError}
      <Field.Error>{reasonError}</Field.Error>
    {:else}
      <Field.Description>Goes on the audit trail. No emails or phone numbers.</Field.Description>
    {/if}
  </Field.Root>
</ConfirmDialog>
