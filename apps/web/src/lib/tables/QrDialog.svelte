<script lang="ts">
  import { generateTableQr, type TableView } from '@ocopus/client-core';
  import { Button, CopyButton, Dialog, Icon, QrCode, toast } from '@ocopus/ui';
  import { writeMessage } from './errors';
  import type { TablesWorkspace } from './workspace';

  /**
   * One table's QR code (TBL-FR-15; brief §7.2; T12): the code on its scan
   * well with "Scan to order", the link with Copy, and Print. Managers can
   * create a code for a table that has none. Drawn locally from the table's
   * short link (PR D1), which never changes; resetting links only changes
   * the token the short link hands out.
   */
  interface Props {
    open: boolean;
    w: TablesWorkspace;
    table: TableView | null;
    onChanged: () => void;
  }
  let { open = $bindable(false), w, table, onChanged }: Props = $props();
  let busy = $state(false);

  async function generate() {
    if (!table) return;
    busy = true;
    try {
      await generateTableQr(w.client, w.page.businessId, table.id);
      toast.success(`QR code ready for ${table.name}`);
      onChanged();
    } catch (failure) {
      toast.error("Couldn't create the code", { description: writeMessage(failure) });
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    {#if table}
      <Dialog.Header>
        <Dialog.Title>{table.name} · QR code</Dialog.Title>
        <Dialog.Description
          >Guests scan it to see the menu and order at this table.</Dialog.Description
        >
      </Dialog.Header>
      {#if table.qr}
        <div class="flex flex-col items-center gap-3 rounded-2xl bg-scan-paper px-6 py-6">
          <QrCode value={table.qr.url} label="QR code for {table.name}" size={220} />
          <p class="text-[0.9375rem] font-semibold text-scan-ink">Scan to order · {table.name}</p>
        </div>
        <div class="flex items-center gap-2 rounded-lg bg-muted px-3 py-2">
          <span class="min-w-0 flex-1 truncate font-mono text-[0.8125rem] text-muted-foreground"
            >{table.qr.url}</span
          >
          <CopyButton
            value={table.qr.url}
            label="Copy"
            aria-label="Copy the link for {table.name}"
            variant="ghost"
            size="sm"
          />
        </div>
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>Close</Button>
          <Button
            href="{w.page.tenant}/tables/qr/print?ids={table.id}"
            target="_blank"
            rel="noopener"
          >
            <Icon name="printer" size={16} /> Print
          </Button>
        </Dialog.Footer>
      {:else}
        <p class="text-sm text-muted-foreground">{table.name} doesn't have a code yet.</p>
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>Close</Button>
          {#if w.page.access.qrManage}
            <Button disabled={busy} aria-busy={busy} onclick={generate}
              >{busy ? 'Creating…' : 'Create QR code'}</Button
            >
          {/if}
        </Dialog.Footer>
      {/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>
