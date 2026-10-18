<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
      toast.success(m.tables_qr_ready({ table: table.name }));
      onChanged();
    } catch (failure) {
      toast.error(m.tables_qr_create_failed(), { description: writeMessage(failure) });
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    {#if table}
      <Dialog.Header>
        <Dialog.Title>{m.tables_qr_title({ table: table.name })}</Dialog.Title>
        <Dialog.Description>{m.tables_qr_lead()}</Dialog.Description>
      </Dialog.Header>
      {#if table.qr}
        <div class="flex flex-col items-center gap-3 rounded-2xl bg-scan-paper px-6 py-6">
          <QrCode value={table.qr.url} label={m.tables_qr_for({ table: table.name })} size={220} />
          <p class="text-[0.9375rem] font-semibold text-scan-ink">
            {m.tables_qr_scan_to_order({ table: table.name })}
          </p>
        </div>
        <div class="flex items-center gap-2 rounded-lg bg-muted px-3 py-2">
          <span class="min-w-0 flex-1 truncate font-mono text-[0.8125rem] text-muted-foreground"
            >{table.qr.url}</span
          >
          <CopyButton
            value={table.qr.url}
            label={m.common_copy()}
            aria-label={m.tables_qr_copy_link({ table: table.name })}
            variant="ghost"
            size="sm"
          />
        </div>
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>{m.common_close()}</Button>
          <Button
            href="{w.page.tenant}/tables/qr/print?ids={table.id}"
            target="_blank"
            rel="noopener"
          >
            <Icon name="printer" size={16} />
            {m.common_print()}
          </Button>
        </Dialog.Footer>
      {:else}
        <p class="text-sm text-muted-foreground">{m.tables_qr_none({ table: table.name })}</p>
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>{m.common_close()}</Button>
          {#if w.page.access.qrManage}
            <Button disabled={busy} aria-busy={busy} onclick={generate}
              >{busy ? m.tables_qr_creating() : m.tables_qr_create()}</Button
            >
          {/if}
        </Dialog.Footer>
      {/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>
