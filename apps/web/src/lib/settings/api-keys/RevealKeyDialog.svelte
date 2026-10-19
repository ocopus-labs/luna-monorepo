<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
    class="max-w-[35rem]"
    onInteractOutside={(e) => e.preventDefault()}
    data-testid="reveal-dialog"
  >
    <Dialog.Header>
      <Dialog.Title>{m.settings_keys_reveal_title()}</Dialog.Title>
      <Dialog.Description>
        {event === 'rotated'
          ? m.settings_keys_reveal_rotated({ name: keyName })
          : m.settings_keys_reveal_created({ name: keyName })}
      </Dialog.Description>
    </Dialog.Header>

    <Field.Root>
      <Field.Label>{m.settings_keys_key()}</Field.Label>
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
          label={shown ? m.settings_keys_hide() : m.settings_keys_show()}
          icon={shown ? 'eye-off' : 'eye'}
          variant="outline"
          onclick={() => (shown = !shown)}
        />
      </div>
    </Field.Root>
    <CopyButton
      value={secret}
      label={m.settings_keys_copy_key()}
      variant="primary"
      size="md"
      class="self-start"
      oncopy={() => {
        copied = true;
        confirming = false;
      }}
    />

    <div class="flex flex-col gap-2 border-t pt-4">
      <p class="text-sm font-medium text-foreground">{m.settings_keys_connect_ai()}</p>
      <McpSnippet {url} {serverName} secret={shown ? secret : null} compact />
      {#if !shown}
        <p class="text-xs text-muted-foreground">{m.settings_keys_show_hint()}</p>
      {/if}
    </div>

    {#if confirming}
      <Alert tone="warning" title={m.settings_keys_not_copied()} class="scroll-mb-24">
        {m.settings_keys_close_anyway_q()}
        {#snippet actions()}
          <Button variant="outline" size="sm" onclick={() => (confirming = false)}
            >{m.settings_keys_go_back()}</Button
          >
          <Button variant="destructive" size="sm" onclick={requestClose}
            >{m.settings_keys_close_anyway()}</Button
          >
        {/snippet}
      </Alert>
    {/if}

    <Dialog.Footer>
      <Button variant={copied ? 'primary' : 'secondary'} onclick={requestClose}
        >{m.settings_keys_copied_it()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
