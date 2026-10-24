<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button } from '@ocopus/ui';

  /**
   * CAT-3: someone else saved this item, category or group while it was open
   * here (409 `CATALOG_VERSION_CONFLICT`). Calm, not an error: the edit is
   * still on screen. Reload shows their version (dropping this edit); Keep my
   * edit saves this one over theirs on purpose.
   */
  interface Props {
    busy?: boolean;
    onReload: () => void;
    onKeep: () => void;
    class?: string;
  }

  let { busy = false, onReload, onKeep, class: className }: Props = $props();
</script>

<Alert tone="warning" title={m.catalog_conflict_title()} class={className}>
  {m.catalog_conflict_body()}
  {#snippet actions()}
    <Button size="sm" variant="outline" disabled={busy} onclick={onReload}>
      {m.catalog_conflict_reload()}
    </Button>
    <Button size="sm" disabled={busy} onclick={onKeep}>{m.catalog_conflict_keep()}</Button>
  {/snippet}
</Alert>
