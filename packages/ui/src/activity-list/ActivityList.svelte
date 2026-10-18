<script lang="ts" module>
  export interface ActivityEntry {
    id: string;
    /** Preformatted time ("12:41 pm"). */
    time: string;
    /** `datetime` attribute (ISO). */
    at: string;
    /** "Ravi marked Masala dosa ready". */
    text: string;
    detail?: string | null;
    /** Money events get the brand dot. */
    emphasis?: boolean;
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';

  /**
   * An activity timeline (O04, orders-kds-brief §8.1): a thin rail with a dot
   * per event, the time in tabular figures and one sentence. The newest
   * `initial` entries show; "Show all N" expands in place.
   */
  interface Props {
    entries: readonly ActivityEntry[];
    initial?: number;
    label?: string;
    class?: string;
  }

  let { entries, initial = 5, label, class: className }: Props = $props();
  let expanded = $state(false);
  const shown = $derived(expanded ? entries : entries.slice(0, initial));
</script>

<div class={cn('flex flex-col', className)}>
  <ol aria-label={label ?? m.ui_activity_label()} class="relative flex flex-col">
    {#each shown as entry, i (entry.id)}
      <li class="relative flex gap-3 pb-4 last:pb-0">
        {#if i < shown.length - 1}
          <span class="absolute top-4 bottom-0 left-[3.5px] w-px bg-border" aria-hidden="true"
          ></span>
        {/if}
        <span
          class={cn(
            'relative mt-1.5 size-2 shrink-0 rounded-full',
            entry.emphasis ? 'bg-primary-ink' : 'bg-muted-foreground/60',
          )}
          aria-hidden="true"
        ></span>
        <div class="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:gap-3">
          <time
            datetime={entry.at}
            class="w-16 shrink-0 text-[0.8125rem] leading-5 text-muted-foreground tabular-nums"
            >{entry.time}</time
          >
          <div class="min-w-0 flex-1">
            <p class="text-sm leading-5 text-foreground">{entry.text}</p>
            {#if entry.detail}<p class="text-[0.8125rem] leading-5 text-muted-foreground">
                {entry.detail}
              </p>{/if}
          </div>
        </div>
      </li>
    {/each}
  </ol>
  {#if entries.length > initial}
    <button
      type="button"
      class="mt-3 inline-flex h-11 cursor-pointer items-center self-start text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      aria-expanded={expanded}
      onclick={() => (expanded = !expanded)}
    >
      {expanded ? m.ui_activity_show_fewer() : m.ui_activity_show_all({ count: entries.length })}
    </button>
  {/if}
</div>
