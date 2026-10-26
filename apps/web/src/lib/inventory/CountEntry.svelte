<script lang="ts">
  import {
    countEntryForWire,
    countEntryTotal,
    countKeys,
    draftFromLine,
    entryUnitsFor,
    formatQuantity,
    formatTime,
    groupByCategory,
    saveCountLines,
    toPresentedError,
    withScannedLine,
    type CountEntryDraft,
    type PolicyClient,
    type StockCountDetail,
    type StockCountLine,
    type StockCountScanResult,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { MAX_COUNT_ENTRY_PARTS } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Field,
    Icon,
    IconButton,
    Input,
    Progress,
    Select,
    Switch,
    cn,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { categoryLabel } from './format';
  import CountScanField from './CountScanField.svelte';

  /**
   * Count entry (inventory-brief §5.4, §4 tablet frame): one row per item,
   * grouped by category, with big numeric fields and the item's count units
   * beside them (`[1] Case + [22] pc`), the base total under it ("= 46 pc").
   * Rows save as you go: each change is batched and sent after a pause (or on
   * leaving the field); resending the same entry is a no-op on the server.
   * Blind for STAFF (D13): the server sends no expected figure, so there is
   * nothing to show. A manager can toggle "Show expected".
   *
   * RX-12: above the rows, count by scan (a variant barcode or SKU, in this
   * device's zone). Scans from every device add up on the line; a typed
   * entry adds to them. Each line shows what was scanned, by zone.
   */
  interface Props {
    count: StockCountDetail;
    businessId: string;
    timezone: string;
    client: PolicyClient;
    editable: boolean;
  }
  let { count, businessId, timezone, client, editable }: Props = $props();
  const queryClient = useQueryClient();

  let showExpected = $state(false);
  let drafts = $state<Record<string, CountEntryDraft[]>>({});
  let saving = $state<Record<string, 'saving' | 'saved' | 'error'>>({});
  let error = $state<string | null>(null);
  // Not rendered: just the ids waiting for the next save.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const unitsOf = (l: StockCountLine) => {
    const list = entryUnitsFor(l.baseUnit, l.units);
    return list.some((u) => u.value === l.displayUnit)
      ? list
      : [{ value: l.displayUnit, label: l.displayUnit }, ...list];
  };
  const defaultsOf = (l: StockCountLine) => {
    const countUnit = l.units.find((u) => u.isCountDefault)?.name;
    return [...new Set([countUnit, l.displayUnit].filter((u): u is string => !!u))];
  };
  const draftOf = (l: StockCountLine) =>
    drafts[l.inventoryItemId] ?? draftFromLine(l, defaultsOf(l));

  const groups = $derived(groupByCategory(count.lines));
  const counted = $derived(count.lines.filter((l) => l.countedBase != null).length);

  function setPart(l: StockCountLine, i: number, patch: Partial<CountEntryDraft>) {
    const next = draftOf(l).map((p, j) => (j === i ? { ...p, ...patch } : p));
    drafts = { ...drafts, [l.inventoryItemId]: next };
    schedule(l.inventoryItemId);
  }
  function addPart(l: StockCountLine) {
    const d = draftOf(l);
    const used = new Set(d.map((p) => p.unit));
    const unit = unitsOf(l).find((u) => !used.has(u.value))?.value ?? l.displayUnit;
    drafts = { ...drafts, [l.inventoryItemId]: [...d, { unit, qty: '' }] };
  }
  function removePart(l: StockCountLine, i: number) {
    drafts = { ...drafts, [l.inventoryItemId]: draftOf(l).filter((_, j) => j !== i) };
    schedule(l.inventoryItemId);
  }

  function schedule(id: string) {
    dirty.add(id);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 700);
  }

  async function flush() {
    if (timer) clearTimeout(timer);
    timer = null;
    const ids = [...dirty];
    dirty.clear();
    const lines = ids
      .map((id) => {
        const d = drafts[id];
        if (!d) return null;
        // A part that isn't a number yet waits for the next change.
        const typed = d.filter((p) => p.qty.trim());
        const line = count.lines.find((l) => l.inventoryItemId === id);
        if (line && typed.length && countEntryTotal(typed, line.baseUnit, line.units) === null)
          return null;
        return { inventoryItemId: id, entry: countEntryForWire(d) };
      })
      .filter((l): l is { inventoryItemId: string; entry: { unit: string; qty: number }[] } => !!l);
    if (!lines.length) return;
    saving = { ...saving, ...Object.fromEntries(lines.map((l) => [l.inventoryItemId, 'saving'])) };
    try {
      const res = await saveCountLines(client, businessId, count.id, lines);
      const byId = new Map(res.lines.map((l) => [l.inventoryItemId, l]));
      queryClient.setQueryData<StockCountDetail>(countKeys.detail(businessId, count.id), (old) =>
        old
          ? {
              ...old,
              countedCount: res.countedCount,
              lines: old.lines.map((l) => byId.get(l.inventoryItemId) ?? l),
            }
          : old,
      );
      saving = { ...saving, ...Object.fromEntries(lines.map((l) => [l.inventoryItemId, 'saved'])) };
      resyncSoon();
      error = null;
    } catch (e) {
      for (const l of lines) dirty.add(l.inventoryItemId);
      saving = { ...saving, ...Object.fromEntries(lines.map((l) => [l.inventoryItemId, 'error'])) };
      error = toPresentedError(e).message;
    }
  }

  $effect(() => () => {
    if (timer) {
      clearTimeout(timer);
      void flush();
    }
  });

  /**
   * The count's totals, Post guard and review flags are the server's: after
   * scans (or typed saves) settle for a moment, reload the count once, so
   * Review never shows the figures from before the scanning.
   */
  let resyncTimer: ReturnType<typeof setTimeout> | null = null;
  function resyncSoon() {
    if (resyncTimer) clearTimeout(resyncTimer);
    resyncTimer = setTimeout(() => {
      resyncTimer = null;
      onResync();
    }, 1500);
  }
  // Leaving entry (to Review) with a reload pending: reload now.
  $effect(() => () => {
    if (resyncTimer) {
      clearTimeout(resyncTimer);
      resyncTimer = null;
      onResync();
    }
  });
  function onScanned(res: StockCountScanResult) {
    queryClient.setQueryData<StockCountDetail>(countKeys.detail(businessId, count.id), (old) =>
      old ? withScannedLine(old, res) : old,
    );
    resyncSoon();
  }
  function onResync() {
    void queryClient.invalidateQueries({ queryKey: countKeys.detail(businessId, count.id) });
  }
  /** A dot separator that keeps its spaces next to an interpolation. */
  const SEP = ' · ';
  const zonesOf = (l: StockCountLine) =>
    l.zones
      .map((z) =>
        m.inv_count_zone_qty({
          zone: z.zone || m.inv_count_scan_no_zone(),
          qty: formatQuantity(z.qtyBase, l.baseUnit, l.displayUnit),
        }),
      )
      .join(', ');

  const show = (base: string | null | undefined, l: StockCountLine) =>
    formatQuantity(base ?? null, l.baseUnit, l.displayUnit);
  const keepInView = (e: FocusEvent) =>
    (e.currentTarget as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' });
</script>

<div class="flex flex-col gap-6">
  {#if editable}
    <CountScanField {client} {businessId} countId={count.id} {onScanned} {onResync} />
  {/if}
  <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
    <div class="flex min-w-60 flex-1 flex-col gap-2">
      <p class="text-sm text-muted-foreground tabular-nums" role="status">
        <RichText text={m.inv_count_progress_rich({ progress: slot('progress') })}
          >{#snippet part()}<span class="font-medium text-foreground"
              >{m.inv_count_of({ counted, total: count.lines.length })}</span
            >{/snippet}</RichText
        >
      </p>
      <Progress
        value={counted}
        max={Math.max(1, count.lines.length)}
        label={m.inv_count_lines_counted()}
        valueText={m.inv_count_of({ counted, total: count.lines.length })}
        class="max-w-md"
      />
    </div>
    {#if count.canSeeExpected && editable}
      <Field.Root orientation="horizontal" class="items-center gap-3">
        <Field.Label class="text-sm font-normal text-muted-foreground"
          >{m.inv_count_show_expected()}</Field.Label
        >
        <Switch bind:checked={showExpected} />
      </Field.Root>
    {/if}
  </div>
  {#if !count.canSeeExpected}
    <p class="text-sm text-muted-foreground">
      {m.inv_count_blind_note()}
    </p>
  {/if}
  {#if error}
    <Alert tone="destructive" title={m.inv_not_saved()}>
      {error}
      {#snippet actions()}<Button variant="outline" size="sm" onclick={() => flush()}
          >{m.common_try_again()}</Button
        >{/snippet}
    </Alert>
  {/if}

  {#each groups as g (g.category)}
    <section class="flex flex-col" aria-labelledby={`cat-${g.category}`}>
      <h2
        id={`cat-${g.category}`}
        class="border-b pb-2 text-[0.8125rem] font-medium tracking-wide text-muted-foreground uppercase"
      >
        {categoryLabel(g.category)}
      </h2>
      <ul class="divide-y">
        {#each g.lines as l (l.inventoryItemId)}
          {@const d = draftOf(l)}
          {@const total = countEntryTotal(d, l.baseUnit, l.units)}
          {@const state = saving[l.inventoryItemId]}
          <li class="grid gap-3 py-4 xl:grid-cols-[minmax(0,14rem)_1fr] xl:items-start xl:gap-6">
            <div class="flex min-w-0 flex-col gap-0.5 xl:pt-3">
              <span
                class="text-[0.9375rem] font-medium text-foreground"
                id={`line-${l.inventoryItemId}`}>{l.name}</span
              >
              <span class="text-xs text-muted-foreground tabular-nums">
                {#if l.countedAt}
                  {l.countedBy ?? m.inv_count_counted()} · {formatTime(l.countedAt, {
                    timeZone: timezone,
                  })}
                {:else}
                  {m.inv_count_not_counted()}
                {/if}
                {#if showExpected && count.canSeeExpected && l.expectedBase}
                  · {m.inv_count_expected_qty({ qty: show(l.expectedBase, l) })}
                {/if}
              </span>
            </div>
            <div class="flex flex-col gap-2">
              <div class="flex flex-wrap items-end gap-2">
                {#each d as part, i (i)}
                  {#if i > 0}<span class="pb-3 text-muted-foreground" aria-hidden="true">+</span
                    >{/if}
                  <div class="flex items-end gap-1.5">
                    <Field.Root class="w-28">
                      <Field.Label class={cn(i > 0 && 'sr-only')}>
                        {i === 0 ? m.inv_count_counted() : m.inv_count_and()}<span class="sr-only">
                          {l.name}</span
                        >
                      </Field.Label>
                      <Input
                        value={part.qty}
                        oninput={(e) => setPart(l, i, { qty: e.currentTarget.value })}
                        onblur={() => flush()}
                        onfocus={keepInView}
                        inputmode="decimal"
                        autocomplete="off"
                        disabled={!editable}
                        class="h-12 text-lg tabular-nums"
                      />
                    </Field.Root>
                    <Field.Root class="w-28">
                      <Field.Label class="sr-only"
                        >{m.inv_count_unit_for({ name: l.name })}</Field.Label
                      >
                      <Select
                        value={part.unit}
                        options={unitsOf(l)}
                        onValueChange={(v) => setPart(l, i, { unit: v })}
                        disabled={!editable}
                        class="h-12"
                      />
                    </Field.Root>
                    {#if editable && d.length > 1}
                      <IconButton
                        icon="close"
                        label={m.inv_count_remove_unit({ unit: part.unit, name: l.name })}
                        variant="ghost"
                        onclick={() => removePart(l, i)}
                      />
                    {/if}
                  </div>
                {/each}
                {#if editable && d.length < MAX_COUNT_ENTRY_PARTS && unitsOf(l).length > d.length}
                  <Button
                    variant="ghost"
                    size="touch"
                    class="text-muted-foreground"
                    aria-label={m.inv_count_add_unit_for({ name: l.name })}
                    onclick={() => addPart(l)}><Icon name="plus" size={16} />{m.inv_unit()}</Button
                  >
                {/if}
              </div>
              <p
                class="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground tabular-nums"
                aria-live="polite"
              >
                {#if total !== null}
                  <span>= <span class="font-medium text-foreground">{show(total, l)}</span></span>
                {:else if d.some((p) => p.qty.trim())}
                  <span class="text-destructive">{m.inv_err_enter_number()}</span>
                {/if}
                {#if Number(l.scannedBase) > 0}
                  <span data-scanned={l.inventoryItemId}
                    >{m.inv_count_scanned({
                      qty: show(l.scannedBase, l),
                      zones: zonesOf(l),
                    })}{#if l.countedBase}{SEP}{m.inv_count_counted_total({
                        qty: show(l.countedBase, l),
                      })}{/if}</span
                  >
                {/if}
                {#if state === 'saving'}<span>{m.common_saving()}</span
                  >{:else if state === 'saved'}<span class="inline-flex items-center gap-1"
                    ><Icon name="check" size={16} />{m.inv_saved()}</span
                  >{:else if state === 'error'}<span class="text-destructive"
                    >{m.inv_not_saved()}</span
                  >{/if}
              </p>
            </div>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</div>
