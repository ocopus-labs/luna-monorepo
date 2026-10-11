<script lang="ts">
  import type { Snippet } from 'svelte';
  import Button from '../button/Button.svelte';
  import { Table } from '../table';
  import { cn } from '../utils';
  import {
    formatValue,
    isNumericFormat,
    readPath,
    toEnvelope,
    type FormatContext,
  } from './envelope';

  /**
   * A tool result (agent contract §6) rendered without knowing the tool:
   * `table`, `record`, `series`, `text`, `raw`, or the generic JSON view for
   * anything not migrated. Money is in major units and formatted with the
   * business currency from `/status`. A `series` always has its table: the
   * chart comes from the `chart` snippet when the app supplies one, and
   * "Show table" switches to the figures.
   */
  interface Props extends FormatContext {
    output: unknown;
    /** Rows shown before "Showing n of m". */
    maxRows?: number;
    chart?: Snippet<[{ t: string; v: number }[], 'money' | 'count']>;
    class?: string;
  }

  let {
    output,
    currency,
    timeZone,
    locale,
    formatMoney,
    maxRows = 25,
    chart,
    class: className,
  }: Props = $props();

  const ctx = $derived<FormatContext>({ currency, timeZone, locale, formatMoney });
  const envelope = $derived(toEnvelope(output));
  let asTable = $state(false);
  const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;
  const pointLabel = (t: string) => (ISO_DAY.test(t) ? formatValue(t, 'date', ctx) : t);
</script>

<div class={cn('flex max-w-full flex-col gap-2', className)} data-testid="envelope">
  {#if envelope?.title}
    <p class="text-sm font-medium text-foreground">{envelope.title}</p>
  {/if}

  {#if envelope?.kind === 'table'}
    {@const shown = envelope.rows.slice(0, maxRows)}
    {#if envelope.rows.length === 0}
      <p class="text-sm text-muted-foreground">No rows.</p>
    {:else}
      <Table.Root label={envelope.title ?? 'Result'}>
        <Table.Header>
          <Table.Row>
            {#each envelope.columns as col (col.key)}
              <Table.Head numeric={isNumericFormat(col.format)}>{col.label}</Table.Head>
            {/each}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each shown as row, r (r)}
            <Table.Row>
              {#each envelope.columns as col (col.key)}
                <Table.Cell numeric={isNumericFormat(col.format)}>
                  {formatValue(readPath(row, col.key), col.format, ctx)}
                </Table.Cell>
              {/each}
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
      {#if envelope.rows.length > shown.length}
        <p class="text-xs text-muted-foreground">
          Showing {shown.length} of {envelope.rows.length}.
        </p>
      {/if}
    {/if}
  {:else if envelope?.kind === 'record'}
    <dl class="flex flex-col divide-y border-y text-sm">
      {#each envelope.fields as field, i (i)}
        <div class="grid grid-cols-[minmax(7rem,35%)_1fr] gap-3 py-2">
          <dt class="text-muted-foreground">{field.label}</dt>
          <dd
            class={cn(
              'break-words text-foreground',
              isNumericFormat(field.format) && 'tabular-nums',
            )}
          >
            {formatValue(field.value, field.format, ctx)}
          </dd>
        </div>
      {/each}
    </dl>
  {:else if envelope?.kind === 'series'}
    {@const format = envelope.unit === 'money' ? 'money' : 'number'}
    {#if chart && !asTable}
      {@render chart(envelope.points, envelope.unit)}
    {:else}
      <Table.Root label={envelope.title ?? 'Series'}>
        <Table.Header>
          <Table.Row>
            <Table.Head>When</Table.Head>
            <Table.Head numeric>{envelope.unit === 'money' ? 'Amount' : 'Count'}</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each envelope.points as point, i (i)}
            <Table.Row>
              <Table.Cell>{pointLabel(point.t)}</Table.Cell>
              <Table.Cell numeric>{formatValue(point.v, format, ctx)}</Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {/if}
    {#if chart}
      <Button variant="ghost" size="sm" class="self-start" onclick={() => (asTable = !asTable)}>
        {asTable ? 'Show chart' : 'Show table'}
      </Button>
    {/if}
  {:else if envelope?.kind === 'text'}
    <p class="text-sm whitespace-pre-line text-foreground">{envelope.text}</p>
  {:else}
    {@const data = envelope?.kind === 'raw' ? envelope.data : output}
    <pre
      class="max-h-64 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs leading-5 text-foreground">{typeof data ===
      'string'
        ? data
        : JSON.stringify(data, null, 2)}</pre>
  {/if}
</div>
