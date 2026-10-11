<script lang="ts">
  import { Alert, Button, CopyButton, Dialog, Field, IconButton, Input } from '@ocopus/ui';
  import McpSnippet from './McpSnippet.svelte';

  /**
   * Reveal once (ai13, AI-FR-34). The raw key lives only in the parent's
   * component state and this dialog's props; it is never put in a store, the
   * URL, storage or a log, and the parent clears it when this closes. The
   * dialog can't be dismissed by a click outside, and closing before a copy
   * asks once.
   */
  interface Props {
    /** The raw key; empty closes the dialog. */
    secret: string;
    keyName: string;
    url: string;
    serverName: string;
    /** "created" or "rotated", for the title line. */
    event?: 'created' | 'rotated';
    onClose: () => void;
  }

  let { secret, keyName, url, serverName, event = 'created', onClose }: Props = $props();

  let shown = $state(false);
  let copied = $state(false);
  let confirming = $state(false);

  // A new key is a new reveal: nothing carries over from the last one.
  $effect(() => {
    if (secret) {
      shown = false;
      copied = false;
      confirming = false;
    }
  });

  const masked = $derived('•'.repeat(Math.min(secret.length, 44)));

  function requestClose() {
    if (!copied && !confirming) {
      confirming = true;
      return;
    }
    shown = false;
    onClose();
  }
</script>

<Dialog.Root bind:open={() => !!secret, (next) => !next && requestClose()}>
  <Dialog.Content
    class="max-w-[35rem] max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none"
    onInteractOutside={(e) => e.preventDefault()}
    data-testid="reveal-dialog"
  >
    <Dialog.Header>
      <Dialog.Title>Copy your key now</Dialog.Title>
      <Dialog.Description>
        {event === 'rotated' ? `“${keyName}” was rotated. ` : `“${keyName}” is ready. `}This is the
        only time it’s shown. Store it somewhere safe; if you lose it, rotate the key.
      </Dialog.Description>
    </Dialog.Header>

    <Field.Root>
      <Field.Label>Key</Field.Label>
      <div class="flex items-center gap-2">
        <Input
          value={shown ? secret : masked}
          readonly
          autocomplete="off"
          spellcheck={false}
          class="font-mono text-sm"
          data-testid="api-key-value"
        />
        <IconButton
          label={shown ? 'Hide key' : 'Show key'}
          icon={shown ? 'eye-off' : 'eye'}
          variant="outline"
          onclick={() => (shown = !shown)}
        />
      </div>
    </Field.Root>
    <CopyButton
      value={secret}
      label="Copy key"
      variant="primary"
      size="md"
      class="self-start"
      oncopy={() => {
        copied = true;
        confirming = false;
      }}
    />

    <div class="flex flex-col gap-2 border-t pt-4">
      <p class="text-sm font-medium text-foreground">Connect an AI tool</p>
      <McpSnippet {url} {serverName} secret={shown ? secret : null} compact />
      {#if !shown}
        <p class="text-xs text-muted-foreground">Choose Show to put the real key in the snippet.</p>
      {/if}
    </div>

    {#if confirming}
      <Alert tone="warning" title="You haven’t copied the key" class="scroll-mb-24">
        Close anyway? It can’t be shown again.
        {#snippet actions()}
          <Button variant="outline" size="sm" onclick={() => (confirming = false)}>Go back</Button>
          <Button variant="destructive" size="sm" onclick={requestClose}>Close anyway</Button>
        {/snippet}
      </Alert>
    {/if}

    <Dialog.Footer>
      <Button variant={copied ? 'primary' : 'secondary'} onclick={requestClose}
        >I’ve copied it</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
