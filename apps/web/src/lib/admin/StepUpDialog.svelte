<script lang="ts">
  import { toPresentedError, verifyStepUp, type PolicyClient } from '@ocopus/client-core';
  import { Button, Dialog, Field, Icon, Input, OtpInput } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { stepUpGate } from './step-up.svelte';

  /**
   * The step-up prompt (D15): one per admin shell, opened by `withStepUp`.
   * A 6-digit authenticator code, or a backup code. Accepted codes open a
   * 15-minute window for this session; the action that asked is retried.
   */
  interface Props {
    client: PolicyClient;
  }

  let { client }: Props = $props();

  let code = $state('');
  let backup = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  const ready = $derived(backup ? code.trim().length >= 8 : /^\d{6}$/.test(code));

  async function submit() {
    if (!ready || busy) return;
    busy = true;
    error = null;
    try {
      await verifyStepUp(client, code.trim());
      code = '';
      stepUpGate.settle(true);
    } catch (failure) {
      error = toPresentedError(failure).message;
      code = '';
    } finally {
      busy = false;
    }
  }

  function onOpenChange(next: boolean) {
    if (next) return;
    code = '';
    error = null;
    backup = false;
    // A no-op once the gate is settled (after a successful code).
    stepUpGate.settle(false);
  }
</script>

<Dialog.Root open={stepUpGate.open} {onOpenChange}>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <span
        class="mb-1 flex size-10 items-center justify-center rounded-xl bg-muted text-foreground"
        aria-hidden="true"><Icon name="two-factor" size={20} /></span
      >
      <Dialog.Title>Confirm it’s you</Dialog.Title>
      <Dialog.Description>
        This changes something sensitive. Enter a code from your authenticator app; you won’t be
        asked again for 15 minutes.
      </Dialog.Description>
    </Dialog.Header>
    <form
      class="flex flex-col gap-4"
      onsubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {#if backup}
        <Field.Root>
          <Field.Label>Backup code</Field.Label>
          <Input
            bind:value={code}
            autocomplete="one-time-code"
            spellcheck={false}
            class="font-mono tracking-wider uppercase"
          />
          <Field.Description>Each backup code works once.</Field.Description>
        </Field.Root>
      {:else}
        <Field.Root>
          <Field.Label>Authenticator code</Field.Label>
          <OtpInput bind:value={code} autofocus onComplete={() => void submit()} />
        </Field.Root>
      {/if}
      <FormAlert message={error} />
      <Dialog.Footer class="items-center sm:justify-between">
        <Button
          variant="link"
          size="sm"
          class="px-0"
          onclick={() => {
            backup = !backup;
            code = '';
            error = null;
          }}>{backup ? 'Use the authenticator app' : 'Use a backup code'}</Button
        >
        <div class="flex gap-2">
          <Button variant="outline" onclick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!ready}>Confirm</Button>
        </div>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
