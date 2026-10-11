<script lang="ts">
  import { setApiKeyExpiry, type ApiKeyRow } from '@ocopus/client-core';
  import { Alert, Button, Dialog } from '@ocopus/ui';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import ExpiryField from './ExpiryField.svelte';
  import { expiryInstant, refusalOf, type ExpiryChoice, type Refusal } from './present';

  /**
   * Give a key made before expiry was required an end date (BE-KEY-14). It
   * keeps working until then. Only ever shortens a key's life; the server
   * refuses a later date.
   */
  interface Props {
    target: ApiKeyRow | null;
    ws: SettingsWorkspace;
    maxDays: number;
    onDone: () => void;
  }

  let { target = $bindable(null), ws, maxDays, onDone }: Props = $props();

  let choice = $state<ExpiryChoice>('90');
  let custom = $state('');
  let busy = $state(false);
  let refusal = $state<Refusal | null>(null);

  const at = $derived(expiryInstant(choice, custom, ws.timezone, maxDays));

  function close() {
    target = null;
    choice = '90';
    custom = '';
    refusal = null;
  }

  async function save() {
    if (!target || !at) return;
    busy = true;
    refusal = null;
    try {
      await setApiKeyExpiry(ws.client, ws.businessId, target.id, at);
      close();
      onDone();
    } catch (error) {
      refusal = refusalOf(error, (id) => id, 5);
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open={() => !!target, (next) => !next && close()}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Set an expiry{target ? ` for “${target.name}”` : ''}</Dialog.Title>
      <Dialog.Description>
        This key was made before expiry was required. It keeps working until the date you choose.
      </Dialog.Description>
    </Dialog.Header>
    <ExpiryField
      bind:choice
      bind:custom
      timeZone={ws.timezone}
      {maxDays}
      error={!at && choice === 'custom'
        ? 'Choose a date between tomorrow and a year from today.'
        : refusal?.at === 'expiry'
          ? refusal.message
          : ''}
    />
    {#if refusal && refusal.at === 'form'}<Alert tone="destructive">{refusal.message}</Alert>{/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={close} disabled={busy}>Cancel</Button>
      <Button onclick={save} loading={busy} disabled={!at}>Set expiry</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
