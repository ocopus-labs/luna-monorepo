<script lang="ts">
  import { formatDateTime, generateMissingQrs, generateTableQr, rotateTableQr, type TableView } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, ConfirmDialog, CopyButton, DropdownMenu, EmptyState, ErrorState, Icon, IconButton, QrCode, Skeleton, toast } from '@ocopus/ui';
  import QrDialog from '$lib/tables/QrDialog.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { writeMessage } from '$lib/tables/errors';
  import { getTablesWorkspace, refreshFloor, tablesQuery } from '$lib/tables/workspace';

  /**
   * Table QR codes (TBL-FR-15; brief §7): every table with its code, Create
   * missing (never changes an existing link), print sheets, links as CSV,
   * and Rotate for one table behind a warning (Q57). Codes are drawn locally
   * from the stored URL.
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
      toast.success(n ? `Created ${n} ${n === 1 ? 'code' : 'codes'}` : 'Every table already has a code', { description: 'Existing codes didn’t change.' });
    } catch (failure) {
      toast.error("Couldn't create codes", { description: writeMessage(failure) });
    } finally {
      generating = false;
      refresh();
    }
  }
  async function createOne(x: TableView) {
    try {
      await generateTableQr(w.client, t.businessId, x.id);
      toast.success(`Code ready for ${x.name}`);
    } catch (failure) {
      toast.error("Couldn't create the code", { description: writeMessage(failure) });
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
      toast.success(`New code for ${x.name}`, {
        description: 'The old printed code no longer opens this table.',
        action: { label: 'Print new code', onClick: () => window.open(`${t.tenant}/tables/qr/print?ids=${x.id}`, '_blank', 'noopener') },
      });
    } catch (failure) {
      toast.error("Couldn't rotate the code", { description: writeMessage(failure) });
    } finally {
      rotating = false;
      refresh();
    }
  }

  function csv() {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const body = ['Table,Number,Section,Link', ...all.filter((x) => x.qr).map((x) => [x.name, x.number, x.section, x.qr!.url].map(esc).join(','))].join('\n');
    const url = URL.createObjectURL(new Blob([body], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${t.slug}-table-links.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  let viewFor = $state<TableView | null>(null);
  let viewOpen = $state(false);
  const viewTable = $derived(viewFor ? (all.find((x) => x.id === viewFor!.id) ?? viewFor) : null);
  const sections = $derived([...new Set(all.map((x) => x.section))]);
</script>

<svelte:head><title>QR codes · {t.businessName}</title></svelte:head>

{#if !a.qrView}
  <StateNotice icon="lock" title="Table QR codes are off" body="Turn on QR ordering in Settings to give each table a code guests can scan." />
{:else}
  <div class="flex flex-col gap-6 pb-10">
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex flex-col gap-1">
        <Button variant="ghost" href="{t.tenant}/tables/layout" class="-ml-3 self-start text-muted-foreground"><Icon name="arrow-left" size={16} /> Floor</Button>
        <h2 class="text-[1.25rem] font-semibold text-foreground">QR codes</h2>
        <p class="text-[0.875rem] text-muted-foreground tabular-nums">{all.length - missing.length} of {all.length} tables have a code</p>
      </div>
      <div class="flex flex-wrap gap-2">
        {#if a.qrManage && missing.length}
          <Button variant="outline" disabled={generating} aria-busy={generating} onclick={createMissing}>
            {generating ? 'Creating…' : `Create missing (${missing.length})`}
          </Button>
        {/if}
        <Button variant="outline" onclick={csv} disabled={all.length === missing.length}><Icon name="download" size={16} /> Links (CSV)</Button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <Button {...props} disabled={all.length === missing.length}><Icon name="printer" size={16} /> Print</Button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            <DropdownMenu.Item onSelect={() => window.open(`${t.tenant}/tables/qr/print?layout=tent`, '_blank', 'noopener')}>Table tents (4 per A4)</DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => window.open(`${t.tenant}/tables/qr/print?layout=sticker`, '_blank', 'noopener')}>Stickers (12 per A4)</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>
    </div>

    {#if tables.isPending}
      <div class="flex flex-col divide-y">{#each [0, 1, 2, 3] as i (i)}<div class="flex items-center gap-4 py-3"><Skeleton class="size-10" /><Skeleton class="h-5 w-40" /></div>{/each}</div>
    {:else if tables.isError}
      <ErrorState title="Couldn't load tables" message="Check the connection and try again." onRetry={() => tables.refetch()} class="items-start text-left" />
    {:else if all.length === 0}
      <EmptyState icon="qr" align="start" title="No tables yet" description="Add tables on the floor first; each gets its own code." />
    {:else}
      {#each sections as s (s)}
        <section class="flex flex-col" aria-label={s}>
          {#if sections.length > 1}<h3 class="border-b pb-2 text-[0.8125rem] font-semibold text-muted-foreground">{s}</h3>{/if}
          <ul class="divide-y">
            {#each all.filter((x) => x.section === s) as x (x.id)}
              <li class="flex min-h-16 flex-wrap items-center gap-4 py-2.5 sm:flex-nowrap">
                {#if x.qr}
                  <Button variant="ghost" class="size-12 shrink-0 rounded-lg bg-scan-paper p-1 hover:bg-scan-paper" aria-label="View {x.name}'s code" onclick={() => { viewFor = x; viewOpen = true; }}>
                    <QrCode value={x.qr.url} label="" size={40} />
                  </Button>
                {:else}
                  <span class="flex size-12 shrink-0 items-center justify-center rounded-lg border border-dashed text-muted-foreground"><Icon name="qr" size={20} /></span>
                {/if}
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="text-[0.9375rem] font-semibold text-foreground">{x.name}</span>
                  {#if x.qr}
                    <span class="truncate font-mono text-[0.75rem] text-muted-foreground">{x.qr.url}</span>
                  {:else}
                    <span class="text-[0.8125rem] text-muted-foreground">No code yet</span>
                  {/if}
                </span>
                {#if x.qr?.generatedAt}<span class="text-[0.8125rem] text-muted-foreground tabular-nums max-md:hidden">Created {formatDateTime(x.qr.generatedAt, { timeZone: t.timezone })}</span>{/if}
                {#if x.qr}
                  <CopyButton value={x.qr.url} label="Copy" aria-label="Copy {x.name}'s link" variant="ghost" size="sm" />
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      {#snippet child({ props })}
                        <IconButton {...props} label="More for {x.name}" icon="more" />
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end">
                      <DropdownMenu.Item onSelect={() => { viewFor = x; viewOpen = true; }}>View</DropdownMenu.Item>
                      <DropdownMenu.Item onSelect={() => window.open(`${t.tenant}/tables/qr/print?ids=${x.id}`, '_blank', 'noopener')}>Print this table</DropdownMenu.Item>
                      {#if a.qrRotate}
                        <DropdownMenu.Separator />
                        <DropdownMenu.Item class="text-destructive" onSelect={() => { rotateFor = x; rotateOpen = true; }}><Icon name="rotate" size={16} /> Rotate code…</DropdownMenu.Item>
                      {/if}
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                {:else if a.qrManage}
                  <Button variant="outline" size="sm" class="h-10" onclick={() => createOne(x)}>Create</Button>
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/each}
    {/if}
  </div>
{/if}

<QrDialog bind:open={viewOpen} {w} table={viewTable} onChanged={refresh} />

<ConfirmDialog
  bind:open={rotateOpen}
  title="Rotate {rotateFor?.name}'s code?"
  description="Printed codes for this table will stop working. Reprint and replace them."
  confirmLabel="Rotate code"
  cancelLabel="Keep code"
  tone="destructive"
  busy={rotating}
  onConfirm={rotate}
/>
