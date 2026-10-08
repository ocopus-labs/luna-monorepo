<script lang="ts">
  import { Alert, Button } from '@ocopus/ui';
  import type { SectionForm } from './form.svelte';

  /**
   * 409 SETTINGS_CONFLICT on this section: the user's edits stay visible,
   * Save is off, and Reload takes the other person's copy (BE-SET-02, D3).
   */
  interface Props {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any section draft
    form: SectionForm<any>;
  }

  let { form }: Props = $props();
  let reloading = $state(false);
</script>

{#if form.conflict}
  <Alert tone="warning" title="Updated elsewhere" role="alert">
    Someone else saved {form.label.toLowerCase()} after you opened it. Your edits are still below; reload to
    see their version, then make your changes again.
    {#snippet actions()}
      <Button
        variant="outline"
        size="sm"
        loading={reloading}
        onclick={async () => {
          reloading = true;
          await form.reload();
          reloading = false;
        }}>Reload {form.label.toLowerCase()}</Button
      >
    {/snippet}
  </Alert>
{/if}
{#if form.failure}
  <Alert tone="destructive" role="alert">{form.failure}</Alert>
{/if}
