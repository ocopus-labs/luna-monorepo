<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Tooltip from '../tooltip/Tooltip.svelte';
  import { cn } from '../utils';

  /**
   * The live indicator (FND-FR-59): bound to the socket manager's state, never
   * hard-coded. Text is always present: "Live", "Reconnecting · updating every
   * 15 s", "Offline", "Live updates off". `compact` hides the words visually on
   * a phone but keeps them for screen readers and the tooltip.
   */
  interface Props {
    state: 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline' | 'refused';
    /** Fallback poll, seconds, named while not live. */
    pollSeconds?: number;
    /** "Updated 12:58" for the tooltip. */
    updated?: string | null;
    /**
     * The screen is showing data saved on this device ("Offline · saved
     * 10:42", read-layer-brief §5.5). Replaces the state words; the dot turns
     * to the warning colour unless the connection is down (destructive).
     */
    saved?: string | null;
    compact?: boolean;
    class?: string;
  }

  let {
    state,
    pollSeconds,
    updated = null,
    saved = null,
    compact = false,
    class: className,
  }: Props = $props();

  const text = $derived(
    saved
      ? saved
      : state === 'live'
        ? m.ui_connection_live()
        : state === 'connecting' || state === 'idle'
          ? m.ui_connection_connecting()
          : state === 'reconnecting'
            ? pollSeconds
              ? m.ui_connection_reconnecting_poll({ seconds: pollSeconds })
              : m.ui_connection_reconnecting()
            : state === 'offline'
              ? m.ui_connection_offline()
              : m.ui_connection_off(),
  );
  // Saved data on a live connection (a refetch failed) is a warning, not "Live".
  const tone = $derived(
    state === 'offline' || state === 'refused'
      ? 'bg-destructive'
      : state === 'live' && !saved
        ? 'bg-success'
        : 'bg-warning',
  );
</script>

<Tooltip content={updated ? m.ui_connection_updated({ status: text, time: updated }) : text}>
  {#snippet trigger(props)}
    <span
      {...props}
      role="status"
      class={cn(
        'inline-flex h-8 items-center gap-2 rounded-full px-2.5 text-[0.8125rem] font-medium whitespace-nowrap text-muted-foreground',
        'focus-visible:outline-2 focus-visible:outline-ring',
        className,
      )}
    >
      <span class="relative flex size-2" aria-hidden="true">
        {#if state === 'live' && !saved}<span
            class="absolute inline-flex size-full animate-ping rounded-full bg-success/50 motion-reduce:hidden"
          ></span>{/if}
        <span class={cn('relative inline-flex size-2 rounded-full', tone)}></span>
      </span>
      <span class={cn(compact && 'sr-only')}>{text}</span>
    </span>
  {/snippet}
</Tooltip>
