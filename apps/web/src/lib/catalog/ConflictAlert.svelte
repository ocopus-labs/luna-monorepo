<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button } from '@ocopus/ui';

  /**
   * CAT-3: someone else saved this item, category or group while it was open
   * here (409 `CATALOG_VERSION_CONFLICT`). Calm, not an error: the edit is
   * still on screen. Reload shows their version (dropping this edit); Keep my
   * edit saves this one over theirs on purpose. Scrolled into view, since the
   * save button may sit far below it.
   */
  interface Props {
    busy?: boolean;
    /** Where the reload can't show their version in place (a sheet that closes). */
    closesOnReload?: boolean;
    onReload: () => void;
    onKeep: () => void;
    class?: string;
  }

  let {
    busy = false,
    closesOnReload = false,
    onReload,
    onKeep,
    class: className,
  }: Props = $props();
  let anchor = $state<HTMLDivElement | null>(null);
  $effect(() => {
    anchor?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
</script>

<div bind:this={anchor} class={className}>
  <Alert tone="warning" title={m.catalog_conflict_title()}>
    {m.catalog_conflict_body()}
    {#snippet actions()}
      <Button size="sm" variant="outline" disabled={busy} onclick={onReload}>
        {closesOnReload ? m.catalog_conflict_reload_close() : m.catalog_conflict_reload()}
      </Button>
      <Button size="sm" loading={busy} onclick={onKeep}>{m.catalog_conflict_keep()}</Button>
    {/snippet}
  </Alert>
</div>
