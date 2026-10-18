<script lang="ts">
  import { syncIndicator } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, cn } from '@ocopus/ui';
  import { hubLink } from '$lib/hub/hub.svelte';
  import { offlineOutbox } from './outbox.svelte';
  import { reachability } from './reachability.svelte';
  import { offlineWrite } from './write-gate.svelte';

  /**
   * The till's connection indicator with the outbox in it (OFF-04,
   * offline-write-brief §12.2): "Online", "Sending 3…", "Offline · 4 to send
   * · until Thu 14:00", the grant running out, "Offline billing stopped", and
   * a badge when something needs someone. LAN-02: "Offline — kitchen
   * connected" while the outlet hub is authority, "Kitchen link lost" when a
   * hub is designated but can't be reached. Tapping it opens the sync sheet.
   * `touch` gives the work surfaces their 48 px target.
   */
  interface Props {
    timeZone?: string;
    touch?: boolean;
    /** Words hidden on a narrow bar (kept for screen readers). */
    compact?: boolean;
    onOpen: () => void;
  }
  let { timeZone, touch = false, compact = false, onOpen }: Props = $props();

  const view = $derived(
    syncIndicator({
      online: reachability.online,
      status: offlineOutbox.status,
      gate: offlineWrite.gate,
      timeZone,
      hub: hubLink.indicator(!reachability.online),
    }),
  );
  const toneClass = $derived(
    view.tone === 'success'
      ? 'bg-success-soft text-success-soft-foreground hover:bg-success-soft/80'
      : view.tone === 'info'
        ? 'bg-info-soft text-info-soft-foreground hover:bg-info-soft/80'
        : view.tone === 'destructive'
          ? 'bg-destructive-soft text-destructive-soft-foreground hover:bg-destructive-soft/80'
          : 'bg-warning-soft text-warning-soft-foreground hover:bg-warning-soft/80',
  );
  const dot = $derived(
    view.tone === 'success'
      ? 'bg-success'
      : view.tone === 'info'
        ? 'bg-info'
        : view.tone === 'destructive'
          ? 'bg-destructive'
          : 'bg-warning',
  );
</script>

<Button
  variant="ghost"
  size={touch ? 'touch' : 'sm'}
  class={cn('relative gap-2 rounded-full px-3 text-xs font-medium', touch && 'min-h-12', toneClass)}
  onclick={onOpen}
  aria-haspopup="dialog"
  aria-label={view.attention
    ? m.offline_sync_open_label_attention({ label: view.label, count: view.attention })
    : m.offline_sync_open_label({ label: view.label })}
  data-sync-indicator={view.state}
  data-sync-pending={view.pending}
>
  {#if view.state === 'sending'}
    <Icon name="refresh" size={16} class="motion-safe:animate-spin" />
  {:else if view.state.startsWith('offline')}
    <Icon name="wifi-off" size={16} />
  {:else}
    <span class={cn('size-1.5 rounded-full', dot)} aria-hidden="true"></span>
  {/if}
  <span class={cn('max-w-[22rem] truncate', compact && 'sr-only')}>{view.label}</span>
  {#if view.attention > 0}
    <span
      class="flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-[0.6875rem] font-bold text-destructive-foreground tabular-nums"
      aria-hidden="true">{view.attention}</span
    >
  {/if}
</Button>
