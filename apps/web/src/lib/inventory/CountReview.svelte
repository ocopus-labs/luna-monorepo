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
  import { COUNT_VARIANCE_REASONS } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { countVarianceReasonLabel } from './labels';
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
  const reasonOptions = $derived(
    COUNT_VARIANCE_REASONS.map((r) => ({ value: r, label: countVarianceReasonLabel(r) })),
  );
  /** A dot separator that keeps its spaces next to an interpolation. */
  const SEP = ' · ';
  const posted = $derived(count.status === 'posted');
  const uncountedNames = $derived(
    buckets.uncounted
      .slice(0, 6)
      .map((l) => l.name)
      .join(', '),
  );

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
      <dt class="text-xs text-muted-foreground">{m.inv_expected()}</dt>
      <dd class="text-foreground tabular-nums">{qty(l.expectedBase, l)}</dd>
    </div>
    <div class="flex flex-col">
      <dt class="text-xs text-muted-foreground">{m.inv_count_counted()}</dt>
      <dd class="font-medium text-foreground tabular-nums">{qty(l.countedBase, l)}</dd>
    </div>
    <div class="flex flex-col">
      <dt class="text-xs text-muted-foreground">{m.inv_tab_variance()}</dt>
      <dd class="font-medium text-foreground tabular-nums">
        {signed(l.varianceBase, l)}{#if seeCost}<span class="text-muted-foreground"
            >{SEP}{money(l.varianceValue)}</span
          >{/if}
      </dd>
    </div>
    <div class="flex flex-col">
      <dt class="text-xs text-muted-foreground">{m.inv_review_used_since()}</dt>
      <dd class="text-muted-foreground tabular-nums">
        {qty(l.usageBase, l)}{#if l.variancePctOfUsage}<span>{SEP}{l.variancePctOfUsage}%</span
          >{/if}
      </dd>
    </div>
  </dl>
  {#if l.movedWhileCounting}
    <p class="flex items-start gap-2 text-sm text-muted-foreground" data-moved={l.inventoryItemId}>
      <Icon name="info" size={16} class="mt-0.5 shrink-0" />{m.inv_count_moved_while_counting()}
    </p>
  {/if}
{/snippet}

<div class="flex flex-col gap-8">
  <section aria-labelledby="outside-h" class="flex flex-col gap-3">
    <div class="flex items-baseline justify-between gap-4 border-b pb-2">
      <h2 id="outside-h" class="text-base font-semibold text-foreground">
        {m.inv_review_outside()}
        <span class="font-normal text-muted-foreground tabular-nums">{buckets.outside.length}</span>
      </h2>
      {#if seeCost && count.totals?.outsideValue}
        <span class="text-sm font-medium text-foreground tabular-nums"
          >{money(count.totals.outsideValue)}</span
        >
      {/if}
    </div>
    {#if !buckets.outside.length}
      <p class="text-sm text-muted-foreground">
        {m.inv_review_all_inside()}
      </p>
    {:else}
      <ul class="divide-y">
        {#each buckets.outside as l (l.inventoryItemId)}
          {@const r = reasons[l.inventoryItemId] ?? {}}
          {@const needs = showMissing && missing.has(l.inventoryItemId)}
          <li class="flex flex-col gap-4 py-5" data-line={l.inventoryItemId}>
            <div class="flex flex-wrap items-center justify-between gap-3">
              <span class="text-[0.9375rem] font-medium text-foreground">{l.name}</span>
              <ToleranceVerdict verdict="outside" detail={m.inv_review_band({ band: band(l) })} />
            </div>
            {@render figures(l)}
            {#if posted}
              <p class="text-sm text-muted-foreground">
                {l.reasonCode
                  ? countVarianceReasonLabel(l.reasonCode)
                  : m.inv_review_no_reason()}{l.note ? ` · ${l.note}` : ''}
              </p>
            {:else if editable}
              <div class="grid gap-3 sm:grid-cols-[16rem_1fr]">
                <Field.Root invalid={needs && !r.reasonCode} required>
                  <Field.Label>{m.common_reason()}</Field.Label>
                  <Select
                    value={r.reasonCode ?? ''}
                    options={reasonOptions}
                    placeholder={m.inv_pick_reason()}
                    onValueChange={(v) => setReason(l.inventoryItemId, { reasonCode: v })}
                  />
                  <Field.Error
                    message={needs && !r.reasonCode ? m.inv_err_pick_reason() : undefined}
                  />
                </Field.Root>
                <Field.Root
                  invalid={needs && r.reasonCode === 'other'}
                  required={r.reasonCode === 'other'}
                >
                  <Field.Label
                    >{r.reasonCode === 'other'
                      ? m.common_note()
                      : m.inv_note_optional()}</Field.Label
                  >
                  <Input
                    value={r.note ?? ''}
                    oninput={(e) => setReason(l.inventoryItemId, { note: e.currentTarget.value })}
                    maxlength={500}
                    autocomplete="off"
                  />
                  <Field.Error
                    message={needs && r.reasonCode === 'other'
                      ? m.inv_err_say_what_happened()
                      : undefined}
                  />
                </Field.Root>
              </div>
              {#if r.reasonCode === 'recipe_wrong'}
                <Button variant="link" href={itemHref(l.inventoryItemId)} class="self-start px-0"
                  >{m.inv_review_fix_recipe({ name: l.name })}<Icon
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
    <h2 id="within-h" class="sr-only">{m.inv_verdict_within()}</h2>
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
          {m.inv_review_absorbed({
            count: buckets.within.length,
          })}{#if seeCost && count.totals?.withinValue}{SEP}{money(count.totals.withinValue)}{/if}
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
              <span class="text-xs text-muted-foreground tabular-nums"
                >{m.inv_review_band({ band: band(l) })}</span
              >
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
        {m.inv_count_not_counted()}
        <span class="font-normal text-muted-foreground tabular-nums"
          >{buckets.uncounted.length}</span
        >
      </h2>
      <p class="text-sm text-muted-foreground">
        {posted ? m.inv_review_left_out_posted() : m.inv_review_left_out()}
        {buckets.uncounted.length > 6
          ? m.inv_review_names_more({ names: uncountedNames, count: buckets.uncounted.length - 6 })
          : m.inv_review_names({ names: uncountedNames })}
      </p>
    </section>
  {/if}
</div>
