<script lang="ts">
  import { toPresentedError } from '@ocopus/client-core';
  import { Button, Checkbox, Field, Icon, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { goto, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import CameraScanSheet from '$lib/scan/CameraScanSheet.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { CatalogPage } from './access';
  import { findCodeOwner, scanDestination } from './scan-to-add';

  /**
   * Products › Scan to add: scan a product's barcode with the camera (or a
   * USB/Bluetooth scanner into the typed field). A code this business has
   * opens that item (its variant picked out); a new one starts an item with
   * the code on it. "Keep scanning" comes back here after each save, for
   * stocking a shelf. `?scan=1` opens the sheet (the next scan).
   */
  interface Props {
    catalog: CatalogPage;
  }
  let { catalog }: Props = $props();

  const KEEP_KEY = 'ocopus:scan-to-add:keep';
  const client = browserStaffClient();
  let open = $state(false);
  let busy = $state(false);
  let keepScanning = $state(false);

  onMount(() => {
    keepScanning = sessionStorage.getItem(KEEP_KEY) === '1';
    if (page.url.searchParams.get('scan') !== '1') return;
    open = true;
    const url = new URL(page.url);
    url.searchParams.delete('scan');
    replaceState(`${url.pathname}${url.search}${url.hash}`, page.state);
  });

  function setKeep(on: boolean) {
    keepScanning = on;
    sessionStorage.setItem(KEEP_KEY, on ? '1' : '0');
  }

  async function scanned(code: string) {
    busy = true;
    try {
      const owner = await findCodeOwner(client, catalog.businessId, code);
      const to = scanDestination(catalog.base, code, owner, keepScanning);
      if (to.kind === 'open') toast.info(m.catalog_scan_found({ name: to.owner.item.name }));
      await goto(to.href);
    } catch (error) {
      toast.error(toPresentedError(error).message);
    } finally {
      busy = false;
    }
  }
</script>

<Button variant="outline" loading={busy} onclick={() => (open = true)} data-scan-to-add>
  <Icon name="barcode" size={16} />
  {m.catalog_scan_to_add()}
</Button>

<CameraScanSheet
  {open}
  title={m.catalog_scan_to_add_title()}
  description={m.catalog_scan_to_add_body()}
  manualEntry
  onOpenChange={(o) => (open = o)}
  onCode={(code) => void scanned(code)}
>
  {#snippet extra()}
    <Field.Root orientation="horizontal">
      <Checkbox checked={keepScanning} onCheckedChange={(v) => setKeep(v === true)} />
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label>{m.catalog_scan_keep_scanning()}</Field.Label>
        <Field.Description>{m.catalog_scan_keep_scanning_hint()}</Field.Description>
      </div>
    </Field.Root>
  {/snippet}
</CameraScanSheet>
