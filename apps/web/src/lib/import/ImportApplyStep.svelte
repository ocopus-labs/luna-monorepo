<script lang="ts">
  import type { ImportProgress, PolicyClient } from '@ocopus/client-core';
  import type { ImportEntity } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    FactList,
    Icon,
    Progress,
    Section,
    countText,
    moneyText,
  } from '@ocopus/ui';
  import ImportNotices from './ImportNotices.svelte';
  import ImportPhotos from './ImportPhotos.svelte';

  /**
   * RX-16 steps 4 and 5: the batches going in (progress after each one,
   * pause between batches) and the summary when the run is done, with the
   * rows to fix as a file and the way to the imported records.
   */
  interface Props {
    entity: ImportEntity;
    fileName: string;
    totalRows: number;
    progress: ImportProgress | null;
    state: 'running' | 'paused' | 'failed' | 'done';
    error: string | null;
    currency: string;
    tenant: string;
    client: PolicyClient;
    businessId: string;
    onPause: () => void;
    onContinue: () => void;
    onDownloadErrors: () => void;
    onAnother: () => void;
  }

  let {
    entity,
    fileName,
    totalRows,
    progress,
    state,
    error,
    currency,
    tenant,
    client,
    businessId,
    onPause,
    onContinue,
    onDownloadErrors,
    onAnother,
  }: Props = $props();

  const done = $derived(progress?.nextRow ?? 0);
  const c = $derived(progress?.runCounts ?? { create: 0, update: 0, skip: 0, error: 0 });
  const errors = $derived(progress?.errors.length ?? 0);
  const amount = $derived(
    entity === 'stock' ? progress?.runTotals.stockValue : progress?.runTotals.balance,
  );
  const money = $derived(amount !== undefined ? moneyText(amount, currency, { minor: true }) : null);
  const moneyLabel = $derived(
    entity === 'stock'
      ? m.import_stock_value()
      : entity === 'suppliers'
        ? m.import_balance_payable()
        : m.import_balance_receivable(),
  );
  const facts = $derived([
    { id: 'create', label: m.import_count_create(), value: countText(c.create) },
    { id: 'update', label: m.import_count_update(), value: countText(c.update) },
    { id: 'skip', label: m.import_count_skip(), value: countText(c.skip) },
    {
      id: 'error',
      label: m.import_count_error(),
      value: countText(c.error),
      tone: c.error ? ('warning' as const) : ('default' as const),
    },
    ...(entity !== 'items' && money
      ? [{ id: 'money', label: moneyLabel, value: money.short, exact: money.exact }]
      : []),
  ]);
  const open = $derived(
    entity === 'items'
      ? { href: `${tenant}/menu/items`, label: m.import_open_items() }
      : entity === 'stock'
        ? { href: `${tenant}/inventory/stock`, label: m.import_open_stock() }
        : entity === 'suppliers'
          ? { href: `${tenant}/inventory/suppliers`, label: m.import_open_suppliers() }
          : { href: `${tenant}/customers`, label: m.import_open_customers() },
  );
</script>

{#if state === 'done'}
  <div class="flex flex-col gap-10">
    <Section
      title={m.import_done_title()}
      description={m.import_done_lead({ total: countText(totalRows), name: fileName })}
    >
      <FactList label={m.import_done_facts()} facts={facts} />
      {#snippet footnote()}
        {#if errors}<p>{m.import_errors_hint()}</p>{/if}
      {/snippet}
    </Section>
    {#if entity === 'items' && progress && progress.runTotals.images}
      <ImportPhotos {client} {businessId} runId={progress.runId} {fileName} />
    {/if}
    <ImportNotices notices={progress?.notices ?? []} {tenant} />
    <div class="flex flex-wrap items-center gap-3 border-t pt-6">
      {#if errors}
        <Button variant="outline" onclick={onDownloadErrors}>
          <Icon name="download" size={16} />{m.import_errors_download()}
        </Button>
      {/if}
      <Button variant="outline" onclick={onAnother}>{m.import_another()}</Button>
      <Button href={open.href}>{open.label}</Button>
    </div>
  </div>
{:else}
  <Section title={m.import_applying_title()} description={m.import_applying_lead()}>
    <div class="flex max-w-2xl flex-col gap-4" aria-live="polite">
      <Progress
        value={done}
        max={totalRows}
        label={m.import_applying_title()}
        valueText={m.import_progress({ done: countText(done), total: countText(totalRows) })}
        tone={state === 'failed' ? 'warning' : 'primary'}
        hatched
      />
      <p class="text-sm text-muted-foreground tabular-nums">
        {m.import_progress({ done: countText(done), total: countText(totalRows) })} ·
        {m.import_progress_counts({
          created: countText(c.create),
          updated: countText(c.update),
          skipped: countText(c.skip),
          errors: countText(c.error),
        })}
      </p>
      {#if state === 'failed'}
        <Alert tone="warning" title={m.import_failed({ row: countText(done + 1) })}>
          {error}
          {#snippet actions()}
            <Button size="sm" onclick={onContinue}>{m.import_retry()}</Button>
          {/snippet}
        </Alert>
      {:else if state === 'paused'}
        <Alert
          tone="info"
          role="none"
          title={m.import_paused({ row: countText(done), total: countText(totalRows) })}
        >
          {#snippet actions()}
            <Button size="sm" onclick={onContinue}>{m.import_resume()}</Button>
          {/snippet}
        </Alert>
      {:else}
        <div>
          <Button variant="outline" onclick={onPause}>{m.import_pause()}</Button>
        </div>
      {/if}
    </div>
  </Section>
{/if}
