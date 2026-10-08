<script lang="ts">
  import {
    ApiError,
    openDrawer,
    toMinorUnits,
    toPresentedError,
    type DrawerSessionDetail,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Alert, Button, Dialog, Field, MoneyInput } from '@ocopus/ui';

  /**
   * Open the drawer (finance-brief §5.2, FIN-FR-26): the counted float,
   * required, ≥ 0. A 409 `DRAWER_ALREADY_OPEN` closes the dialog and the page
   * shows the session someone else opened.
   */
  interface Props {
    open: boolean;
    businessId: string;
    currency: string;
    client: PolicyClient;
    onOpened: (session: DrawerSessionDetail) => void;
    onAlreadyOpen: () => void;
  }
  let {
    open = $bindable(false),
    businessId,
    currency,
    client,
    onOpened,
    onAlreadyOpen,
  }: Props = $props();

  let amount = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);

  $effect(() => {
    if (open) {
      amount = '';
      error = null;
      touched = false;
    }
  });

  const minor = $derived.by(() => {
    try {
      return amount.trim() ? toMinorUnits(amount, currency) : null;
    } catch {
      return null;
    }
  });
  const invalid = $derived(minor === null);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || busy) return;
    busy = true;
    error = null;
    try {
      const session = await openDrawer(client, businessId, Number(amount));
      open = false;
      onOpened(session);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'DRAWER_ALREADY_OPEN') {
        open = false;
        onAlreadyOpen();
      } else {
        error = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>Open the drawer</Dialog.Title>
        <Dialog.Description
          >Count the float before you open. Cash sales and refunds then add to it until you close.</Dialog.Description
        >
      </Dialog.Header>
      <Field.Root invalid={touched && invalid} required>
        <Field.Label>Opening float</Field.Label>
        <MoneyInput bind:value={amount} {currency} class="h-12 text-lg" />
        {#if touched && invalid}<Field.Error
            >Enter the float you counted (0 if the drawer is empty).</Field.Error
          >{/if}
      </Field.Root>
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}>Cancel</Button>
        <Button type="submit" size="touch" disabled={busy}
          >{busy ? 'Opening…' : 'Open drawer'}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
