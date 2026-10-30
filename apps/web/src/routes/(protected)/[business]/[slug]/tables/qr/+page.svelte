<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { saveFile, saveText } from '$lib/files/save';
  import { publicEnv } from '$lib/env';
  import {
    formatDateTime,
    generateMissingQrs,
    generateTableQr,
    reissueTableQr,
    rotateTableQr,
    type TableView,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    ConfirmDialog,
    CopyButton,
    DropdownMenu,
    ErrorState,
    Icon,
    IconButton,
    ListSkeleton,
    PageEmpty,
    QrCode,
    Section,
    toast,
  } from '@ocopus/ui';
  import QrDialog from '$lib/tables/QrDialog.svelte';
  import { writeMessage } from '$lib/tables/errors';
  import { standPalette } from '$lib/tables/stand-palettes';
  import { getTablesWorkspace, refreshFloor, tablesQuery } from '$lib/tables/workspace';

  /**
   * Table QR codes (TBL-FR-15; brief §7): every table with its code, Create
   * missing (never changes an existing link), print sheets, links as CSV,
   * and Reset links for one table behind a warning (Q57). Codes are drawn locally
   * from the table's link, its permanent short link (PR D1). Download stands
   * makes the printable table stands as a PDF, drawn in the browser so Hindi
   * and Marathi names print correctly.
   */
  const w = getTablesWorkspace();
  const t = $derived(w.page);
  const a = $derived(t.access);
  const queryClient = useQueryClient();
  const tables = createQuery(() => tablesQuery(w));
  const all = $derived(tables.data ?? []);
  const missing = $derived(all.filter((x) => !x.qr));
  const refresh = () => refreshFloor(queryClient, t.businessId);

  let generating = $state(false);
  async function createMissing() {
    generating = true;
    try {
      const n = await generateMissingQrs(w.client, t.businessId);
      toast.success(n ? m.tables_qr_created_n({ count: n }) : m.tables_qr_all_have(), {
        description: m.tables_qr_existing_unchanged(),
      });
    } catch (failure) {
      toast.error(m.tables_qr_create_many_failed(), { description: writeMessage(failure) });
    } finally {
      generating = false;
      refresh();
    }
  }
  async function createOne(x: TableView) {
    try {
      await generateTableQr(w.client, t.businessId, x.id);
      toast.success(m.tables_qr_code_ready({ table: x.name }));
    } catch (failure) {
      toast.error(m.tables_qr_create_failed(), { description: writeMessage(failure) });
    } finally {
      refresh();
    }
  }

  let rotateFor = $state<TableView | null>(null);
  let rotateOpen = $state(false);
  let rotating = $state(false);
  async function rotate() {
    const x = rotateFor;
    if (!x) return;
    rotating = true;
    try {
      await rotateTableQr(w.client, t.businessId, x.id);
      rotateOpen = false;
      toast.success(m.tables_qr_links_reset({ table: x.name }), {
        description: m.tables_qr_links_reset_hint(),
      });
    } catch (failure) {
      toast.error(m.tables_qr_reset_failed(), { description: writeMessage(failure) });
    } finally {
      rotating = false;
      refresh();
    }
  }

  let reissueFor = $state<TableView | null>(null);
  let reissueOpen = $state(false);
  let reissuing = $state(false);
  async function reissue() {
    const x = reissueFor;
    if (!x) return;
    reissuing = true;
    try {
      await reissueTableQr(w.client, t.businessId, x.id);
      reissueOpen = false;
      toast.success(m.tables_qr_new_code({ table: x.name }), {
        description: m.tables_qr_new_code_hint(),
        action: {
          label: m.tables_qr_print_new(),
          onClick: () =>
            window.open(`${t.tenant}/tables/qr/print?ids=${x.id}`, '_blank', 'noopener'),
        },
      });
    } catch (failure) {
      toast.error(m.tables_qr_replace_failed(), { description: writeMessage(failure) });
    } finally {
      reissuing = false;
      refresh();
    }
  }

  function csv() {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const body = [
      'Table,Number,Section,Link',
      ...all
        .filter((x) => x.qr)
        .map((x) => [x.name, x.number, x.section, x.qr!.url].map(esc).join(',')),
    ].join('\n');
    void saveText(body, `${t.slug}-table-links.csv`, 'text/csv');
  }

  let standsBusy = $state(false);
  async function downloadStands(bleedMm: 0 | 3) {
    const withCode = all.filter((x) => x.qr);
    if (!withCode.length) return;
    standsBusy = true;
    try {
      // Imported on use: the drawing code is only needed here.
      const { buildStandsPdf } = await import('$lib/tables/stands');
      const pdf = await buildStandsPdf(
        withCode.map((x) => ({ name: x.name, url: x.qr!.url })),
        {
          businessName: t.businessName,
          logoUrl: t.businessLogo ?? null,
          palette: standPalette(document.documentElement.dataset.palette),
          fontFamily: getComputedStyle(document.body).fontFamily,
          productName: publicEnv().PUBLIC_APP_NAME,
          bleedMm,
        },
      );
      await saveFile(pdf, `${t.slug}-table-stands${bleedMm ? '-bleed' : ''}.pdf`);
      toast.success(m.tables_qr_stands_ready({ count: withCode.length }), {
        description: bleedMm ? m.tables_qr_stands_bleed() : m.tables_qr_stands_size(),
      });
    } catch (failure) {
      toast.error(m.tables_qr_stands_failed(), {
        description:
          failure instanceof Error && failure.name === 'StandsUnsupportedError'
            ? m.tables_qr_stands_unsupported()
            : m.tables_qr_stands_retry(),
      });
    } finally {
      standsBusy = false;
    }
  }

  let viewFor = $state<TableView | null>(null);
  let viewOpen = $state(false);
  const viewTable = $derived(viewFor ? (all.find((x) => x.id === viewFor!.id) ?? viewFor) : null);
  const sections = $derived([...new Set(all.map((x) => x.section))]);
</script>

<svelte:head><title>{m.tables_qr_codes()} · {t.businessName}</title></svelte:head>

{#if !a.qrView}
  <PageEmpty kind="locked" title={m.tables_qr_off_title()} description={m.tables_qr_off_body()} />
{:else}
  <div class="flex flex-col gap-4 pb-10">
    <Button
      variant="ghost"
      href="{t.tenant}/tables/layout"
      class="-ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} /> {m.tables_tab_floor()}</Button
    >
    <Section
      title={m.tables_qr_codes()}
      description={tables.isSuccess && all.length
        ? m.tables_qr_have_code({
            done: String(all.length - missing.length),
            total: String(all.length),
          })
        : undefined}
    >
      {#snippet actions()}
        <div class="flex flex-wrap gap-2">
          {#if a.qrManage && missing.length}
            <Button
              variant="outline"
              disabled={generating}
              aria-busy={generating}
              onclick={createMissing}
            >
              {generating
                ? m.tables_qr_creating()
                : m.tables_qr_create_missing({ count: String(missing.length) })}
            </Button>
          {/if}
          <Button variant="outline" onclick={csv} disabled={all.length === missing.length}
            ><Icon name="download" size={16} /> {m.tables_qr_links_csv()}</Button
          >
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="outline"
                  disabled={all.length === missing.length || standsBusy}
                  aria-busy={standsBusy}
                >
                  <Icon name="download" size={16} />
                  {standsBusy ? m.tables_qr_stands_preparing() : m.tables_qr_stands_download()}
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              <DropdownMenu.Item onSelect={() => downloadStands(0)}
                >{m.tables_qr_stands_own()}</DropdownMenu.Item
              >
              <DropdownMenu.Item onSelect={() => downloadStands(3)}
                >{m.tables_qr_stands_shop()}</DropdownMenu.Item
              >
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button {...props} disabled={all.length === missing.length}
                  ><Icon name="printer" size={16} /> {m.common_print()}</Button
                >
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              <DropdownMenu.Item
                onSelect={() =>
                  window.open(`${t.tenant}/tables/qr/print?layout=tent`, '_blank', 'noopener')}
                >{m.tables_qr_print_tents()}</DropdownMenu.Item
              >
              <DropdownMenu.Item
                onSelect={() =>
                  window.open(`${t.tenant}/tables/qr/print?layout=sticker`, '_blank', 'noopener')}
                >{m.tables_qr_print_stickers()}</DropdownMenu.Item
              >
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </div>
      {/snippet}
      {#snippet footnote()}
        {#if tables.isSuccess && all.length > 0 && all.length === missing.length}
          {a.qrManage ? m.tables_u4_qr_print_needs_codes() : m.tables_u4_qr_print_needs_manager()}
        {/if}
      {/snippet}

      {#if tables.isPending}
        <div aria-busy="true"><ListSkeleton rows={4} /></div>
      {:else if tables.isError}
        <ErrorState
          title={m.tables_load_tables_failed()}
          message={m.tables_check_connection()}
          onRetry={() => tables.refetch()}
          class="items-start text-left"
        />
      {:else if all.length === 0}
        <PageEmpty
          kind="first-run"
          icon="qr"
          title={m.tables_qr_empty_title()}
          description={m.tables_qr_empty_body()}
          action={{
            label: m.tables_tab_floor(),
            href: `${t.tenant}/tables/layout`,
            icon: 'arrow-left',
          }}
        />
      {:else}
        {#each sections as s (s)}
          <section class="flex flex-col" aria-label={s}>
            {#if sections.length > 1}<h3
                class="border-b pb-2 text-[0.8125rem] font-semibold text-muted-foreground"
              >
                {s}
              </h3>{/if}
            <ul class="divide-y">
              {#each all.filter((x) => x.section === s) as x (x.id)}
                <li class="flex min-h-16 flex-wrap items-center gap-4 py-2.5 sm:flex-nowrap">
                  {#if x.qr}
                    <Button
                      variant="ghost"
                      class="size-12 shrink-0 rounded-lg bg-scan-paper p-1 hover:bg-scan-paper"
                      aria-label={m.tables_qr_view_code({ table: x.name })}
                      onclick={() => {
                        viewFor = x;
                        viewOpen = true;
                      }}
                    >
                      <QrCode value={x.qr.url} label="" size={40} />
                    </Button>
                  {:else}
                    <span
                      class="flex size-12 shrink-0 items-center justify-center rounded-lg border border-dashed text-muted-foreground"
                      ><Icon name="qr" size={20} /></span
                    >
                  {/if}
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="text-[0.9375rem] font-semibold text-foreground">{x.name}</span>
                    {#if x.qr}
                      <span class="truncate font-mono text-[0.75rem] text-muted-foreground"
                        >{x.qr.url}</span
                      >
                    {:else}
                      <span class="text-[0.8125rem] text-muted-foreground"
                        >{m.tables_qr_no_code()}</span
                      >
                    {/if}
                  </span>
                  {#if x.qr?.generatedAt}<span
                      class="text-[0.8125rem] text-muted-foreground tabular-nums max-md:hidden"
                      >{m.tables_qr_created_at({
                        when: formatDateTime(x.qr.generatedAt, { timeZone: t.timezone }),
                      })}</span
                    >{/if}
                  {#if x.qr}
                    <CopyButton
                      value={x.qr.url}
                      label={m.common_copy()}
                      aria-label={m.tables_qr_copy_link({ table: x.name })}
                      variant="ghost"
                      size="sm"
                    />
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        {#snippet child({ props })}
                          <IconButton
                            {...props}
                            label={m.tables_details_more_for({ table: x.name })}
                            icon="more"
                          />
                        {/snippet}
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content align="end">
                        <DropdownMenu.Item
                          onSelect={() => {
                            viewFor = x;
                            viewOpen = true;
                          }}>{m.common_view()}</DropdownMenu.Item
                        >
                        <DropdownMenu.Item
                          onSelect={() =>
                            window.open(
                              `${t.tenant}/tables/qr/print?ids=${x.id}`,
                              '_blank',
                              'noopener',
                            )}>{m.tables_qr_print_this()}</DropdownMenu.Item
                        >
                        {#if a.qrRotate}
                          <DropdownMenu.Separator />
                          <DropdownMenu.Item
                            class="text-destructive"
                            onSelect={() => {
                              rotateFor = x;
                              rotateOpen = true;
                            }}
                            ><Icon name="rotate" size={16} />
                            {m.tables_qr_reset_links_menu()}</DropdownMenu.Item
                          >
                          <DropdownMenu.Item
                            class="text-destructive"
                            onSelect={() => {
                              reissueFor = x;
                              reissueOpen = true;
                            }}
                            ><Icon name="qr" size={16} />
                            {m.tables_qr_replace_menu()}</DropdownMenu.Item
                          >
                        {/if}
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  {:else if a.qrManage}
                    <Button variant="outline" onclick={() => createOne(x)}
                      >{m.tables_qr_create_one()}</Button
                    >
                  {/if}
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      {/if}
    </Section>
  </div>
{/if}

<QrDialog bind:open={viewOpen} {w} table={viewTable} onChanged={refresh} />

<ConfirmDialog
  bind:open={rotateOpen}
  title={m.tables_qr_reset_title({ table: rotateFor?.name ?? '' })}
  description={m.tables_qr_reset_body()}
  confirmLabel={m.tables_qr_reset_confirm()}
  cancelLabel={m.tables_qr_reset_keep()}
  tone="destructive"
  busy={rotating}
  onConfirm={rotate}
/>

<ConfirmDialog
  bind:open={reissueOpen}
  title={m.tables_qr_replace_title({ table: reissueFor?.name ?? '' })}
  description={m.tables_qr_replace_body()}
  confirmLabel={m.tables_qr_replace_confirm()}
  cancelLabel={m.tables_qr_replace_keep()}
  tone="destructive"
  busy={reissuing}
  onConfirm={reissue}
/>
