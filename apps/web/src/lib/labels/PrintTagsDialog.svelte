<script lang="ts">
  import {
    LABEL_MAX_COPIES,
    LABEL_PRESETS,
    SHEET_LAYOUTS,
    SHEET_LAYOUT_IDS,
    fetchSettingsBusiness,
    hasMrp,
    isSheetLayoutId,
    labelPreviewSvg,
    labelSheetSvg,
    layoutLabel,
    priceTagContent,
    settingsKeys,
    sheetCapacity,
    toPresentedError,
    type PriceTagRow,
    type SheetLayoutId,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Dialog,
    Field,
    Icon,
    Input,
    SegmentedControl,
    Select,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { devicePrinting, printRuntime } from '$lib/print/device-printing.svelte';
  import { failureMessage } from '$lib/print/till';
  import { browserStaffClient } from '$lib/session/staff';
  import {
    droppedSummary,
    printSheet,
    sheetLayoutLabel,
    sheetsNeeded,
    svgDataUri,
    tagBusiness,
    thisMonth,
  } from './tags';

  /**
   * RX-14: print price tags for some SKUs (retail-plan §2.5). Opened from the
   * variant grid (one row per variant), a goods receipt (received pieces) and,
   * once RX-10 ships its screen, a transfer receipt. Each row's quantity can
   * be changed (0 skips it). Tags go to this device's label printer (the
   * apps, TSPL/ZPL) or onto an A4 sticker sheet through the browser. The
   * legal lines come from Settings › Price tags; the preview shows one tag at
   * the chosen size and what won't fit on it.
   */
  interface Props {
    open: boolean;
    businessId: string;
    timezone?: string;
    rows: readonly PriceTagRow[];
    /** Lines of the source document with nothing in the catalog to tag. */
    unmatched?: number;
    /** Where the tags are for: the item, or "GRN-0012". */
    subject: string;
    onOpenChange: (open: boolean) => void;
  }

  let { open, businessId, timezone, rows, unmatched = 0, subject, onOpenChange }: Props = $props();
  const client = browserStaffClient();

  const settings = createQuery(() => ({
    queryKey: settingsKeys.business(businessId),
    queryFn: () => fetchSettingsBusiness(client, businessId),
    enabled: open,
  }));

  const runtime = printRuntime();
  const labelPrinter = $derived.by(() => {
    if (!runtime) return null;
    const cfg = devicePrinting.config;
    return cfg.printers.find((p) => p.id === cfg.labelPrinterId) ?? null;
  });

  let qty = $state<Record<string, number | null>>({});
  let output = $state<'printer' | 'sheet'>('sheet');
  let layout = $state<SheetLayoutId>('a4-40');
  let skip = $state<number | null>(0);
  let manufactured = $state(thisMonth());
  let printing = $state(false);

  // Fill the form each time it opens.
  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) {
      devicePrinting.load();
      qty = Object.fromEntries(rows.map((r) => [r.key, r.qty]));
      output = labelPrinter ? 'printer' : 'sheet';
      skip = 0;
    }
    wasOpen = open;
  });

  const count = (key: string): number => {
    const n = Math.floor(Number(qty[key] ?? 0));
    return Number.isFinite(n) ? Math.min(LABEL_MAX_COPIES, Math.max(0, n)) : 0;
  };
  const chosen = $derived(rows.map((r) => ({ ...r, qty: count(r.key) })).filter((r) => r.qty > 0));
  const total = $derived(chosen.reduce((n, r) => n + r.qty, 0));
  const noMrp = $derived(chosen.filter((r) => !hasMrp(r)).length);
  const skipped = $derived.by(() => {
    const n = Math.floor(Number(skip));
    return Number.isFinite(n) ? Math.max(0, Math.min(sheetCapacity(layout) - 1, n)) : 0;
  });

  const business = $derived(settings.data ? tagBusiness(settings.data) : null);
  const labelSettings = $derived(settings.data?.labels ?? null);
  const contentOf = (r: PriceTagRow) =>
    priceTagContent(r, labelSettings!, business!, { manufactured });

  /** The tag size the preview draws: the printer's roll or the sheet's sticker. */
  const size = $derived(
    output === 'printer' && labelPrinter
      ? LABEL_PRESETS[labelPrinter.label?.preset ?? '50x25']
      : {
          widthMm: SHEET_LAYOUTS[layout].labelWidthMm,
          heightMm: SHEET_LAYOUTS[layout].labelHeightMm,
        },
  );
  const sample = $derived(chosen[0] && labelSettings && business ? contentOf(chosen[0]) : null);
  const preview = $derived(sample ? svgDataUri(labelPreviewSvg(sample, size)) : null);
  const dropped = $derived(
    sample
      ? droppedSummary(
          layoutLabel({ stock: { ...size, gapMm: 0 }, dpi: 203, content: sample }).dropped,
        )
      : [],
  );

  const layoutOptions = $derived(
    SHEET_LAYOUT_IDS.map((id) => ({ value: id, label: sheetLayoutLabel(id) })),
  );

  async function print(event: SubmitEvent) {
    event.preventDefault();
    if (!labelSettings || !business || total === 0) return;
    printing = true;
    try {
      if (output === 'printer' && labelPrinter) {
        const till = await devicePrinting.till(timezone ?? 'Asia/Kolkata');
        const out = await till?.printLabels(chosen, {
          settings: labelSettings,
          business,
          manufactured,
        });
        if (!out) throw new Error(m.catalog_tags_no_printer());
        toast.success(m.catalog_tags_sent({ count: total, printer: labelPrinter.name }));
      } else {
        const { pages } = labelSheetSvg(
          chosen.map((r) => ({ content: contentOf(r), copies: r.qty })),
          layout,
          { skip: skipped },
        );
        printSheet(pages, m.catalog_tags_sheet_title({ subject }));
        toast.success(m.catalog_tags_sheet_ready({ count: total, sheets: pages.length }));
      }
      onOpenChange(false);
    } catch (error) {
      toast.error(m.catalog_tags_failed(), { description: failureMessage(error) });
    } finally {
      printing = false;
    }
  }
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Content class="max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>{m.catalog_tags_title()}</Dialog.Title>
      <Dialog.Description>{m.catalog_tags_desc({ subject })}</Dialog.Description>
    </Dialog.Header>

    {#if settings.isError}
      <Alert tone="destructive">{toPresentedError(settings.error).message}</Alert>
    {:else if !settings.data}
      <div class="flex flex-col gap-3" role="status">
        <span class="sr-only">{m.common_loading()}</span>
        {#each [0, 1, 2] as i (i)}
          <div class="flex items-center gap-4">
            <Skeleton class="h-4 flex-1" /><Skeleton class="h-11 w-24" />
          </div>
        {/each}
      </div>
    {:else}
      <form class="flex flex-col gap-6" onsubmit={print} novalidate data-print-tags>
        {#if rows.length === 0}
          <p class="text-sm text-muted-foreground">{m.catalog_tags_nothing()}</p>
        {:else}
          <ul class="-my-2 max-h-72 divide-y overflow-y-auto" aria-label={m.catalog_tags_rows()}>
            {#each rows as r (r.key)}
              <li class="flex items-center gap-4 py-2" data-tag-row={r.sku ?? r.key}>
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-sm font-medium text-foreground"
                    >{r.variant ?? r.name}</span
                  >
                  <span class="truncate font-mono text-xs text-muted-foreground"
                    >{r.sku ?? r.barcode ?? m.catalog_tags_no_code()}</span
                  >
                  {#if !hasMrp(r)}
                    <span class="text-xs text-warning-soft-foreground"
                      >{m.catalog_tags_row_no_mrp()}</span
                    >
                  {/if}
                </div>
                <Field.Root class="w-24 shrink-0">
                  <Field.Label class="sr-only"
                    >{m.catalog_tags_qty_of({ name: r.variant ?? r.name })}</Field.Label
                  >
                  <Input
                    type="number"
                    inputmode="numeric"
                    min={0}
                    max={LABEL_MAX_COPIES}
                    bind:value={qty[r.key]}
                    class="text-right tabular-nums"
                  />
                </Field.Root>
              </li>
            {/each}
          </ul>
        {/if}

        {#if unmatched > 0}
          <p class="text-sm text-muted-foreground">
            {m.catalog_tags_unmatched({ count: unmatched })}
          </p>
        {/if}

        {#if labelPrinter}
          <Field.Root>
            <Field.Label>{m.catalog_tags_output()}</Field.Label>
            <SegmentedControl
              size="touch"
              block
              value={output}
              onValueChange={(v) => (output = v as 'printer' | 'sheet')}
              options={[
                { value: 'printer', label: labelPrinter.name },
                { value: 'sheet', label: m.catalog_tags_output_sheet() },
              ]}
            />
          </Field.Root>
        {/if}

        {#if output === 'sheet' || !labelPrinter}
          <div class="grid gap-4 sm:grid-cols-[1fr_10rem]">
            <Field.Root>
              <Field.Label>{m.catalog_tags_sheet()}</Field.Label>
              <Select
                value={layout}
                onValueChange={(v) => {
                  if (isSheetLayoutId(v)) layout = v;
                }}
                options={layoutOptions}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.catalog_tags_skip()}</Field.Label>
              <Input
                type="number"
                inputmode="numeric"
                min={0}
                max={sheetCapacity(layout) - 1}
                bind:value={skip}
                class="tabular-nums"
              />
            </Field.Root>
          </div>
          <p class="-mt-3 text-sm text-muted-foreground">{m.catalog_tags_skip_hint()}</p>
        {/if}

        {#if labelSettings?.packaged}
          <Field.Root class="max-w-xs">
            <Field.Label>{m.catalog_tags_manufactured()}</Field.Label>
            <Input type="month" bind:value={manufactured} />
            <Field.Description>{m.catalog_tags_manufactured_hint()}</Field.Description>
          </Field.Root>
        {/if}

        {#if preview}
          <div class="flex flex-col gap-2 border-t pt-5">
            <h3 class="text-sm font-semibold text-foreground">{m.catalog_tags_preview()}</h3>
            <img
              src={preview}
              alt={m.catalog_tags_preview_alt({
                name: chosen[0]?.variant ?? chosen[0]?.name ?? '',
              })}
              class="w-full max-w-72 self-start rounded-sm border border-border"
              data-tag-preview
            />
            {#if dropped.length}
              <p class="text-sm text-muted-foreground">
                {m.catalog_tags_dropped({ fields: dropped.join(', ') })}
              </p>
            {/if}
          </div>
        {/if}

        {#if noMrp > 0}
          <Alert tone="warning">{m.catalog_tags_no_mrp({ count: noMrp })}</Alert>
        {/if}

        <Dialog.Footer>
          <p class="mr-auto self-center text-sm text-muted-foreground tabular-nums">
            {output === 'sheet' || !labelPrinter
              ? m.catalog_tags_total_sheets({
                  count: total,
                  sheets: sheetsNeeded(layout, total, skipped),
                })
              : m.catalog_tags_total({ count: total })}
          </p>
          <Button type="submit" size="touch" loading={printing} disabled={total === 0}>
            <Icon name="printer" size={16} />{m.catalog_tags_print()}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
