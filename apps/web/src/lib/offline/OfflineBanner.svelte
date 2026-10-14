<script lang="ts">
  import { Button, Icon } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { offlineMode } from './read-only.svelte';

  /**
   * The offline read-only notice (READ-08, read-layer-brief §6.3): the app
   * opened from what this device saved, with no network. It is a labelled
   * region, not a live alert (it stays on every screen while offline).
   * `inline` sits inside a work surface (the till, the KDS) instead of above
   * the shell.
   */
  let { inline = false }: { inline?: boolean } = $props();
  let retrying = $state(false);

  const savedAt = $derived.by(() => {
    const at = offlineMode.savedAt;
    if (!at) return null;
    try {
      return new Intl.DateTimeFormat('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: offlineMode.timeZone ?? undefined,
      }).format(at);
    } catch {
      return null;
    }
  });

  async function retry() {
    retrying = true;
    try {
      await invalidateAll();
    } finally {
      retrying = false;
    }
  }
</script>

{#if offlineMode.readOnly}
  <section
    aria-label="Offline, read only"
    data-offline-banner
    class={[
      'flex flex-wrap items-center gap-x-4 gap-y-2 border-warning/40 bg-warning-soft text-sm text-warning-soft-foreground',
      inline ? 'rounded-lg border px-3 py-2' : 'border-b px-4 py-2.5 sm:px-8 lg:px-12',
    ]}
  >
    <Icon name="wifi-off" size={16} class="shrink-0" />
    <p class="min-w-0 flex-1">
      <span class="font-medium">Offline · read only.</span>
      Showing what this device saved{savedAt ? ` at ${savedAt}` : ''}. Orders, payments and changes
      wait for the connection.
    </p>
    <Button size="sm" variant="outline" loading={retrying} onclick={retry}>Try again</Button>
  </section>
{/if}
