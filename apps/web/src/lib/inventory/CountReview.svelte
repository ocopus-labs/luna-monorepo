<script lang="ts">
  import {
    formatQuantity,
    missingReasons,
    reviewBuckets,
    signedMoneyLabel,
    signedQuantity,
    type StockCountDetail,
    type StockCountLine,
  } from '@ocopus/client-core';
  import { COUNT_VARIANCE_REASON_LABELS, COUNT_VARIANCE_REASONS } from '@ocopus/domain/browser';
  import { Button, Field, Icon, Input, Select, ToleranceVerdict, cn } from '@ocopus/ui';

  /**
   * Count review (inventory-brief §5.4, §9.1): every counted line with
   * expected, counted, the variance in quantity and ₹, usage since the last
   * count and the band. Lines inside the band are absorbed: collapsed under
   * one quiet row ("31 within tolerance · −₹412.30"). Lines outside expand
   * with a required reason ("Other" needs a note). Uncounted lines are left
   * out of the post, never treated as zero (D20). Posted counts show the
   * figures frozen at post.
   */
  export type ReasonDraft = { reasonCode?: string; note?: string };
  interface Props {
    count: StockCountDetail;
    currency: string;
    seeCost: boolean;
    editable: boolean;
    reasons: Record<string, ReasonDraft>;
    showMissing: boolean;
    itemHref: (id: string) => string;
  }
  let {
    count,
    currency,
    seeCost,
    editable,
    reasons = $bindable({}),
    showMissing,
    itemHref,
  }: Props = $props();

  let withinOpen = $state(false);
  const buckets = $derived(reviewBuckets(count.lines));
  const missing = $derived(new Set(missingReasons(buckets.outside, reasons)));
  const reasonOptions = COUNT_VARIANCE_REASONS.map((r) => ({
    value: r,
    label: COUNT_VARIANCE_REASON_LABELS[r],
  }));
  /** A dot separator that keeps its spaces next to an interpolation. */
  const SEP = ' · ';
  const posted = $derived(count.status === 'posted');

  const qty = (b: string | null | undefined, l: StockCountLine) =>
    formatQuantity(b ?? null, l.baseUnit, l.displayUnit);
  const signed = (b: string | null | undefined, l: StockCountLine) =>
    b == null ? '—' : signedQuantity(b, l.baseUnit, l.displayUnit);
  const money = (v: string | null | undefined) => (v == null ? '—' : signedMoneyLabel(v, currency));
  const band = (l: StockCountLine) => `±${qty(l.bandBase, l)}`;
  function setReason(id: string, patch: ReasonDraft) {
    reasons = { ...reasons, [id]: { ...reasons[id], ...patch } };
  }
</script>

{#snippet figures(l: StockCountLine)}
  <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
    <div class="flex flex-col">
      <dt class="text-xs text-muted-foreground">Expected</dt>
      <dd class="text-foreground tabular-nums">{qty(l.expectedBase, l)}</dd>
    </div>
    <div class="flex flex-col">
      <dt class="text-xs text-muted-foreground">Counted</dt>
      <dd class="font-medium text-foreground tabular-nums">{qty(l.countedBase, l)}</dd>
    </div>
    <div class="flex flex-col">
      <dt class="text-xs text-muted-foreground">Variance</dt>
      <dd class="font-medium text-foreground tabular-nums">
        {signed(l.varianceBase, l)}{#if seeCost}<span class="text-muted-foreground"
            >{SEP}{money(l.varianceValue)}</span
          >{/if}
      </dd>
    </div>
    <div class="flex flex-col">
      <dt class="text-xs text-muted-foreground">Used since last count</dt>
      <dd class="text-muted-foreground tabular-nums">
        {qty(l.usageBase, l)}{#if l.variancePctOfUsage}<span>{SEP}{l.variancePctOfUsage}%</span
          >{/if}
      </dd>
    </div>
  </dl>
{/snippet}

<div class="flex flex-col gap-8">
  <section aria-labelledby="outside-h" class="flex flex-col gap-3">
    <div class="flex items-baseline justify-between gap-4 border-b pb-2">
      <h2 id="outside-h" class="text-base font-semibold text-foreground">
        Outside tolerance <span class="font-normal text-muted-foreground tabular-nums"
          >{buckets.outside.length}</span
        >
      </h2>
      {#if seeCost && count.totals?.outsideValue}
        <span class="text-sm font-medium text-foreground tabular-nums"
          >{money(count.totals.outsideValue)}</span
        >
      {/if}
    </div>
    {#if !buckets.outside.length}
      <p class="text-sm text-muted-foreground">
        Every counted line is inside its band. Posting takes them all as counted.
      </p>
    {:else}
      <ul class="divide-y">
        {#each buckets.outside as l (l.inventoryItemId)}
          {@const r = reasons[l.inventoryItemId] ?? {}}
          {@const needs = showMissing && missing.has(l.inventoryItemId)}
          <li class="flex flex-col gap-4 py-5" data-line={l.inventoryItemId}>
            <div class="flex flex-wrap items-center justify-between gap-3">
              <span class="text-[0.9375rem] font-medium text-foreground">{l.name}</span>
              <ToleranceVerdict verdict="outside" detail="band {band(l)}" />
            </div>
            {@render figures(l)}
            {#if posted}
              <p class="text-sm text-muted-foreground">
                {l.reasonCode
                  ? (COUNT_VARIANCE_REASON_LABELS[
                      l.reasonCode as keyof typeof COUNT_VARIANCE_REASON_LABELS
                    ] ?? l.reasonCode)
                  : 'No reason'}{l.note ? ` · ${l.note}` : ''}
              </p>
            {:else if editable}
              <div class="grid gap-3 sm:grid-cols-[16rem_1fr]">
                <Field.Root invalid={needs && !r.reasonCode} required>
                  <Field.Label>Reason</Field.Label>
                  <Select
                    value={r.reasonCode ?? ''}
                    options={reasonOptions}
                    placeholder="Pick a reason"
                    onValueChange={(v) => setReason(l.inventoryItemId, { reasonCode: v })}
                  />
                  <Field.Error message={needs && !r.reasonCode ? 'Pick a reason.' : undefined} />
                </Field.Root>
                <Field.Root
                  invalid={needs && r.reasonCode === 'other'}
                  required={r.reasonCode === 'other'}
                >
                  <Field.Label>Note{r.reasonCode === 'other' ? '' : ' (optional)'}</Field.Label>
                  <Input
                    value={r.note ?? ''}
                    oninput={(e) => setReason(l.inventoryItemId, { note: e.currentTarget.value })}
                    maxlength={500}
                    autocomplete="off"
                  />
                  <Field.Error
                    message={needs && r.reasonCode === 'other' ? 'Say what happened.' : undefined}
                  />
                </Field.Root>
              </div>
              {#if r.reasonCode === 'recipe_wrong'}
                <Button variant="link" href={itemHref(l.inventoryItemId)} class="self-start px-0"
                  >Fix the recipe: see where {l.name} is used<Icon
                    name="chevron-right"
                    size={16}
                  /></Button
                >
              {/if}
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section aria-labelledby="within-h" class="flex flex-col gap-2">
    <h2 id="within-h" class="sr-only">Within tolerance</h2>
    <Button
      variant="ghost"
      class="h-auto min-h-12 justify-between gap-3 rounded-none border-y px-1 py-3 text-left font-normal"
      aria-expanded={withinOpen}
      aria-controls="within-list"
      onclick={() => (withinOpen = !withinOpen)}
    >
      <span class="flex items-center gap-3">
        <ToleranceVerdict verdict="within" compact />
        <span class="text-sm text-foreground tabular-nums">
          {buckets.within.length} absorbed{#if seeCost && count.totals?.withinValue}{SEP}{money(
              count.totals.withinValue,
            )}{/if}
        </span>
      </span>
      <Icon
        name="chevron-down"
        size={16}
        class={cn('text-muted-foreground transition-transform', withinOpen && 'rotate-180')}
      />
    </Button>
    {#if withinOpen}
      <ul id="within-list" class="divide-y">
        {#each buckets.within as l (l.inventoryItemId)}
          <li class="flex flex-col gap-3 py-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <span class="text-sm font-medium text-foreground">{l.name}</span>
              <span class="text-xs text-muted-foreground tabular-nums">band {band(l)}</span>
            </div>
            {@render figures(l)}
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  {#if buckets.uncounted.length}
    <section aria-labelledby="uncounted-h" class="flex flex-col gap-2">
      <h2 id="uncounted-h" class="text-sm font-medium text-foreground">
        Not counted <span class="font-normal text-muted-foreground tabular-nums"
          >{buckets.uncounted.length}</span
        >
      </h2>
      <p class="text-sm text-muted-foreground">
        {posted
          ? 'Left out of the post. Their stock didn’t change.'
          : 'Left out of the post, not set to zero.'}
        {buckets.uncounted
          .slice(0, 6)
          .map((l) => l.name)
          .join(', ')}{buckets.uncounted.length > 6
          ? ` and ${buckets.uncounted.length - 6} more`
          : ''}.
      </p>
    </section>
  {/if}
</div>
