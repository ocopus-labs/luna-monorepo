<script lang="ts">
  import type { Snippet } from 'svelte';
  import { toPresentedError } from '@ocopus/client-core';
  import { Button, Dialog } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';

  /**
   * A confirm step for an action that is hard to undo (PRD 18 §8: Cancel is
   * focused first). The action runs inside the dialog: it stays open and
   * shows the error if the request fails, and closes only on success.
   */
  interface Props {
    open: boolean;
    title: string;
    description?: string;
    confirmLabel: string;
    busyLabel?: string;
    cancelLabel?: string;
    tone?: 'primary' | 'destructive';
    onConfirm: () => Promise<void>;
    children?: Snippet;
  }

  let {
    open = $bindable(false),
    title,
    description,
    confirmLabel,
    busyLabel,
    cancelLabel = 'Cancel',
    tone = 'primary',
    onConfirm,
    children,
  }: Props = $props();

  let busy = $state(false);
  let error = $state<string | null>(null);
  let cancelRef = $state<HTMLElement | null>(null);

  async function confirm() {
    busy = true;
    error = null;
    try {
      await onConfirm();
      open = false;
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open onOpenChange={(next) => next && (error = null)}>
  <Dialog.Content
    onOpenAutoFocus={(event: Event) => {
      event.preventDefault();
      cancelRef?.focus();
    }}
  >
    <Dialog.Header>
      <Dialog.Title>{title}</Dialog.Title>
      {#if description}<Dialog.Description>{description}</Dialog.Description>{/if}
    </Dialog.Header>
    {#if children}<div class="text-sm leading-6 text-foreground">{@render children()}</div>{/if}
    <FormAlert message={error} />
    <Dialog.Footer>
      <Button bind:ref={cancelRef} variant="outline" onclick={() => (open = false)}
        >{cancelLabel}</Button
      >
      <Button
        variant={tone === 'destructive' ? 'destructive' : 'primary'}
        loading={busy}
        onclick={confirm}
      >
        {busy && busyLabel ? busyLabel : confirmLabel}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
