<script lang="ts">
  import { CopyButton, Field, IconButton, Input } from '@ocopus/ui';

  /**
   * The one-time reveal (SET-FR-62): the raw key, masked until asked, with
   * Copy. It lives only in the parent's state and is dropped when the dialog
   * closes; the API never returns it again.
   */
  interface Props {
    value: string;
  }

  let { value }: Props = $props();
  let shown = $state(false);
</script>

<div class="flex flex-col gap-3">
  <Field.Root>
    <Field.Label>Your new key</Field.Label>
    <div class="flex items-center gap-2">
      <Input
        value={shown ? value : '•'.repeat(Math.min(value.length, 40))}
        readonly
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
    <Field.Description>You won't see this key again. Store it somewhere safe now.</Field.Description
    >
  </Field.Root>
  <CopyButton {value} label="Copy key" variant="outline" />
</div>
