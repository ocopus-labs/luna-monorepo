<script lang="ts">
  import { formatRelative, formatTime } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';
  import { onMount } from 'svelte';

  /**
   * "Updated 2 minutes ago · Refresh" for an admin surface: when its rows
   * were last read from the server, and a way to read them again now.
   */
  interface Props {
    /** `dataUpdatedAt` of the query (ms); 0 before the first read. */
    updatedAt: number;
    fetching: boolean;
    onRefresh: () => void;
    class?: string;
  }

  let { updatedAt, fetching, onRefresh, class: className = '' }: Props = $props();

  let now = $state(Date.now());
  onMount(() => {
    const tick = setInterval(() => (now = Date.now()), 15_000);
    return () => clearInterval(tick);
  });
  $effect(() => {
    // A fresh read resets the clock so "just now" is true at once.
    if (updatedAt) now = Math.max(Date.now(), updatedAt);
  });
  const words = $derived(updatedAt ? `Updated ${formatRelative(updatedAt, now)}` : '');
</script>

<div class="flex items-center gap-2 text-sm text-muted-foreground {className}">
  {#if words}
    <span class="tabular-nums" title={formatTime(updatedAt)}>{words}</span>
  {/if}
  <Button
    variant="ghost"
    size="sm"
    onclick={onRefresh}
    disabled={fetching}
    aria-label={fetching ? 'Refreshing' : 'Refresh'}
  >
    <Icon name="refresh" size={16} class={fetching ? 'animate-spin' : ''} />
    {fetching ? 'Refreshing' : 'Refresh'}
  </Button>
</div>
