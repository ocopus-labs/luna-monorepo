<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    ErrorState,
    Icon,
    Img,
    QrCode,
    SegmentedControl,
    Select,
    Skeleton,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { getTablesWorkspace, tablesQuery } from '$lib/tables/workspace';

  /**
   * The QR print sheet (TBL-FR-15; brief §7.3): A4 pages of table tents (A6,
   * 4 per page) or stickers (60 mm, 12 per page), by section or for chosen
   * tables. Always dark on light (the scan tokens) whatever the theme. Every
   * name is a text node, so table names print literally (`<b>x</b>` stays
   * text). The toolbar doesn't print.
   */
  const w = getTablesWorkspace();
  const t = $derived(w.page);
  const tables = createQuery(() => tablesQuery(w));
  const layout = $derived(page.url.searchParams.get('layout') === 'sticker' ? 'sticker' : 'tent');
  const ids = $derived(page.url.searchParams.get('ids')?.split(',').filter(Boolean) ?? null);
  const section = $derived(page.url.searchParams.get('section') ?? 'all');
  const sections = $derived([...new Set((tables.data ?? []).map((x) => x.section))]);
  const shown = $derived(
    (tables.data ?? []).filter(
      (x) => x.qr && (ids ? ids.includes(x.id) : section === 'all' || x.section === section),
    ),
  );
  const perPage = $derived(layout === 'tent' ? 4 : 12);
  const pages = $derived(
    Array.from({ length: Math.ceil(shown.length / perPage) }, (_, i) =>
      shown.slice(i * perPage, (i + 1) * perPage),
    ),
  );

  function set(key: string, value: string | null) {
    const url = new URL(page.url);
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
    void goto(url, { replaceState: true, noScroll: true });
  }
</script>

<svelte:head><title>{m.tables_print_title()} · {t.businessName}</title></svelte:head>

<div class="print-root min-h-dvh bg-muted/40">
  <div
    class="no-print sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b bg-background px-5 py-3"
  >
    <Button variant="ghost" href="{t.tenant}/tables/qr"
      ><Icon name="arrow-left" size={16} /> {m.tables_qr_codes()}</Button
    >
    <SegmentedControl
      aria-label={m.tables_print_layout()}
      value={layout}
      onValueChange={(v) => set('layout', v)}
      options={[
        { value: 'tent', label: m.tables_print_tents() },
        { value: 'sticker', label: m.tables_print_stickers() },
      ]}
    />
    {#if !ids && sections.length > 1}
      <Select
        aria-label={m.tables_editor_section()}
        value={section}
        onValueChange={(v) => set('section', v === 'all' ? null : v)}
        options={[
          { value: 'all', label: m.tables_print_all_sections() },
          ...sections.map((s) => ({ value: s, label: s })),
        ]}
        class="w-44"
      />
    {/if}
    <span class="text-[0.875rem] text-muted-foreground tabular-nums"
      >{m.tables_print_codes({ count: shown.length })} · {m.tables_print_pages({
        count: pages.length,
      })}</span
    >
    <span class="flex-1"></span>
    <Button onclick={() => window.print()} disabled={shown.length === 0}
      ><Icon name="printer" size={16} /> {m.common_print()}</Button
    >
  </div>

  {#if tables.isPending}
    <div class="mx-auto my-8 w-[210mm]"><Skeleton class="h-[297mm] w-full" /></div>
  {:else if tables.isError}
    <div class="p-8">
      <ErrorState
        title={m.tables_load_tables_failed()}
        message={m.error_try_again()}
        onRetry={() => tables.refetch()}
      />
    </div>
  {:else if shown.length === 0}
    <p class="p-8 text-sm text-muted-foreground">{m.tables_print_none()}</p>
  {:else}
    {#each pages as sheet, i (i)}
      <section
        class="sheet mx-auto my-8 bg-scan-paper text-scan-ink shadow-sm"
        aria-label={m.tables_print_page({ page: String(i + 1) })}
      >
        <div
          class={layout === 'tent'
            ? 'grid h-full grid-cols-2 grid-rows-2'
            : 'grid h-full grid-cols-3 grid-rows-4 place-items-center'}
        >
          <!-- i18n-ignore-start -->
          <!-- Printed tents and stickers stay English (decision D1; printing is PR 3). -->
          {#each sheet as x (x.id)}
            {#if layout === 'tent'}
              <article
                class="cut flex flex-col items-center justify-center gap-[4mm] p-[8mm] text-center"
              >
                {#if t.businessLogo}
                  <!-- Tents go to colour printers: the stored logo, not the grey print preset. -->
                  <Img
                    image={t.businessLogo}
                    loading="eager"
                    class="size-[16mm] rounded-[3mm] object-cover"
                  />
                {/if}
                <p class="text-[11pt] font-medium">{t.businessName}</p>
                <p class="text-[20pt] leading-tight font-semibold">Scan to order</p>
                <QrCode value={x.qr!.url} label="QR code for {x.name}" size={227} />
                <p class="text-[32pt] leading-none font-bold">{x.name}</p>
                <p class="text-[9pt] opacity-70">Pay at the table or the counter</p>
              </article>
            {:else}
              <article
                class="flex h-[60mm] w-[60mm] flex-col items-center justify-center gap-[2mm] rounded-[4mm] border border-dashed border-current/30"
              >
                <QrCode value={x.qr!.url} label="QR code for {x.name}" size={166} />
                <p class="text-[13pt] font-bold">{x.name}</p>
              </article>
            {/if}
          {/each}
          <!-- i18n-ignore-end -->
        </div>
      </section>
    {/each}
  {/if}
</div>

<style>
  .sheet {
    width: 210mm;
    height: 297mm;
    break-after: page;
  }
  .cut {
    outline: 1px dashed color-mix(in oklab, currentColor 25%, transparent);
    outline-offset: -1px;
  }
  @media print {
    @page {
      size: A4;
      margin: 0;
    }
    :global(body) {
      background: none;
    }
    .no-print {
      display: none;
    }
    .print-root {
      background: none;
      min-height: 0;
    }
    .sheet {
      margin: 0;
      box-shadow: none;
    }
  }
</style>
