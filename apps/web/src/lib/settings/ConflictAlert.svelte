<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
  <Alert tone="warning" title={m.settings_conflict_title()} role="alert">
    {m.settings_conflict_body({ section: form.label.toLowerCase() })}
    {#snippet actions()}
      <Button
        variant="outline"
        size="sm"
        loading={reloading}
        onclick={async () => {
          reloading = true;
          await form.reload();
          reloading = false;
        }}>{m.settings_conflict_reload({ section: form.label.toLowerCase() })}</Button
      >
    {/snippet}
  </Alert>
{/if}
{#if form.failure}
  <Alert tone="destructive" role="alert">{form.failure}</Alert>
{/if}
