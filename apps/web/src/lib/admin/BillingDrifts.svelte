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
    type BillingDriftListParams,
    type BillingDriftRow,
    UserInputError,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    SegmentedControl,
    Select,
    Table,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import Pager from './Pager.svelte';
  import TableSkeleton from './TableSkeleton.svelte';
  import ListEmpty from './list/ListEmpty.svelte';
  import ListToolbar from './list/ListToolbar.svelte';
  import SortHead from './list/SortHead.svelte';
  import { listFreshness, livePoll, pageVisibility } from './list/freshness.svelte';
  import { AdminList } from './list/list-state.svelte';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * The daily Dodo reconcile's findings (platform-admin §5, phase C): where
   * a subscription row and Dodo disagree, or the MRR ledger and the row do.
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
    placeholderData: (previous) => previous,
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
</script>

<section aria-labelledby="reconcile" class="flex flex-col gap-3">
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h2 id="reconcile" class="text-base font-semibold text-foreground">Dodo reconcile</h2>
      <p class="text-sm text-muted-foreground">
        Every night at 03:30 IST each paid subscription is read back from Dodo.
        {#if drifts.data?.lastRunAt}Last run {formatDateTime(drifts.data.lastRunAt)}.{/if}
        Nothing is changed automatically.
      </p>
    </div>
    <Button variant="outline" size="sm" onclick={runNow} loading={running}>
      <Icon name="refresh" size={16} /> Run check now
    </Button>
  </div>

  <ListToolbar
    {list}
    label="Filter reconcile findings"
    searchPlaceholder="Business or Dodo subscription id"
    dateLabel="Last seen"
    total={drifts.data?.total}
    noun={resolved ? ['resolved finding', 'resolved findings'] : ['open finding', 'open findings']}
    updatedAt={drifts.dataUpdatedAt}
    fetching={drifts.isFetching}
    onRefresh={refresh}
  >
    {#snippet filters()}
      <Field.Root>
        <Field.Label>State</Field.Label>
        <SegmentedControl
          options={stateOptions}
          value={resolved ? 'resolved' : 'open'}
          onValueChange={(v) => list.set({ status: v === 'resolved' ? 'resolved' : null })}
        />
      </Field.Root>
      <Field.Root class="w-48">
        <Field.Label>What differs</Field.Label>
        <Select
          options={fieldOptions}
          value={list.view.facets.field ?? ''}
          onValueChange={(v) => list.set({ field: v || null })}
        />
      </Field.Root>
    {/snippet}
  </ListToolbar>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading reconcile findings"
      headers={[
        'Business',
        'What differs',
        'Our record',
        'Dodo says',
        'First seen',
        'Last seen',
        '',
      ]}
      rows={3}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={3}
      title="Couldn’t load the findings"
      message={section.current.error.message}
      onRetry={() => drifts.refetch()}
      retrying={drifts.isFetching}
      class="items-start text-left"
    />
  {:else if section.current.status === 'empty' && resolved && list.view.activeFilters === 1}
    <EmptyState align="start" level={3} icon="check-circle" title="No resolved findings yet" />
  {:else if section.current.status === 'empty' && list.view.activeFilters > 0}
    <ListEmpty {list} icon="check-circle" title="No findings" />
  {:else if section.current.status === 'empty'}
    <p class="flex items-center gap-2 border-b py-4 text-sm text-muted-foreground">
      <Icon name="check-circle" size={16} class="text-success" /> Our records and Dodo agree.
    </p>
  {:else if drifts.data}
    {@const data = drifts.data}
    <Table.Root
      label={resolved ? 'Resolved reconcile findings' : 'Open reconcile findings'}
      class={drifts.isFetching && !drifts.isRefetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head>Business</Table.Head>
          <Table.Head>What differs</Table.Head>
          <Table.Head>Our record</Table.Head>
          <Table.Head>Dodo says</Table.Head>
          <SortHead {list} key="firstSeenAt" label="First seen" />
          {#if resolved}
            <SortHead {list} key="resolvedAt" label="Resolved" />
          {:else}
            <SortHead {list} key="lastSeenAt" label="Last seen" />
          {/if}
          <Table.Head><span class="sr-only">Actions</span></Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {#each data.data as row (row.id)}
          <Table.Row>
            <Table.Cell class="h-14 py-2">
              {#if row.businessId}
                <a
                  href="/admin/businesses/{row.businessId}?tab=billing"
                  class="text-sm font-medium text-foreground hover:underline"
                  >{row.businessName ?? 'Unnamed business'}</a
                >
              {:else}
                <span class="text-sm text-muted-foreground">No business</span>
              {/if}
            </Table.Cell>
            <Table.Cell class="text-sm">{DRIFT_FIELD_LABEL[row.field] ?? row.field}</Table.Cell>
            <Table.Cell class="text-sm tabular-nums">{ours(row)}</Table.Cell>
            <Table.Cell class="text-sm font-medium tabular-nums">{theirs(row)}</Table.Cell>
            <Table.Cell class="text-sm text-muted-foreground tabular-nums"
              >{formatDateTime(row.firstSeenAt)}</Table.Cell
            >
            <Table.Cell class="text-sm text-muted-foreground tabular-nums"
              >{formatDateTime(
                resolved && row.resolvedAt ? row.resolvedAt : row.lastSeenAt,
              )}</Table.Cell
            >
            <Table.Cell class="text-right">
              {#if !row.resolvedAt}
                <Button variant="ghost" size="sm" onclick={() => ask(row)}>Acknowledge</Button>
              {:else if row.resolution}
                <span class="text-xs text-muted-foreground"
                  >{row.resolution.replace(/_/g, ' ')}</span
                >
              {/if}
            </Table.Cell>
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    <Pager page={data.page} totalPages={data.totalPages} onPage={(p) => list.setPage(p)} />
  {/if}
</section>

<ConfirmDialog
  bind:open
  title="Acknowledge this finding"
  description="Fix the subscription first (change plan, cancel or extend), or confirm Dodo is right and its webhook will follow. This only closes the note; it changes no billing."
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
