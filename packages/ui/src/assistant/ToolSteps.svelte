<script lang="ts" module>
  export type ToolStepState = 'running' | 'done' | 'failed' | 'refused' | 'waiting' | 'declined';

  export interface ToolStep {
    id: string;
    /** Plain-language label: "Read today's orders". */
    label: string;
    state: ToolStepState;
    /** Resource label for the summary ("Orders"). */
    resource?: string;
    /** Server error text for a failed step, or a reason for a refused one. */
    detail?: string;
    durationMs?: number;
  }

  const STATE_WORD: Record<ToolStepState, string> = {
    running: 'Running',
    done: 'Done',
    failed: 'Failed',
    refused: 'Not allowed for your role',
    waiting: 'Waiting for you',
    declined: 'Declined',
  };

  export function toolStepStateWord(state: ToolStepState): string {
    return STATE_WORD[state];
  }

  /** "Used 3 tools · Orders, Menu" (assistant brief §5.3). */
  export function toolStepsSummary(steps: readonly ToolStep[]): string {
    const n = steps.length;
    const resources = [...new Set(steps.map((s) => s.resource).filter((r): r is string => !!r))];
    const head = `Used ${n} ${n === 1 ? 'tool' : 'tools'}`;
    return resources.length ? `${head} · ${resources.join(', ')}` : head;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import Spinner from '../spinner/Spinner.svelte';
  import { cn } from '../utils';

  /**
   * Tool activity for one answer (assistant brief §5.3): a single collapsed
   * line that expands into a hairline timeline, one row per step. Steps are
   * rows, never cards. While a step runs the line shows it live with a
   * spinner ("…" under reduced motion).
   */
  interface Props {
    steps: ToolStep[];
    open?: boolean;
    /** Rendered under a finished step (the result envelope). */
    result?: Snippet<[ToolStep]>;
    class?: string;
  }

  let { steps, open = $bindable(false), result, class: className }: Props = $props();

  const uid = $props.id();
  const live = $derived(steps.find((s) => s.state === 'running'));
  const waiting = $derived(steps.filter((s) => s.state === 'waiting').length);
  const failed = $derived(steps.some((s) => s.state === 'failed'));

  function duration(ms: number | undefined): string | null {
    if (ms === undefined) return null;
    return ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
  }

  const toneOf = (state: ToolStepState) =>
    state === 'failed'
      ? 'text-destructive'
      : state === 'refused' || state === 'waiting'
        ? 'text-warning-soft-foreground'
        : 'text-muted-foreground';
</script>

{#if steps.length > 0}
  <div class={cn('flex flex-col', className)} data-testid="tool-steps">
    <button
      type="button"
      class="-mx-2 flex min-h-11 items-center gap-2 self-start rounded-lg px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      aria-expanded={open}
      aria-controls={`${uid}-steps`}
      onclick={() => (open = !open)}
    >
      <Icon
        name="chevron-right"
        size={16}
        class={cn('transition-transform motion-reduce:transition-none', open && 'rotate-90')}
      />
      {#if live}
        <span class="inline-flex items-center gap-2 text-foreground">
          <!-- Under reduced motion the label's own "…" stands in for the spinner. -->
          <Spinner label={null} class="text-muted-foreground motion-reduce:hidden" />
          {live.label}…
        </span>
      {:else}
        <span>{toolStepsSummary(steps)}</span>
        {#if waiting}<span class="-ml-1 text-warning-soft-foreground"
            >· {waiting} waiting for you</span
          >{/if}
        {#if failed}<span class="-ml-1 text-destructive">· Not all finished</span>{/if}
      {/if}
    </button>

    {#if open}
      <ol id={`${uid}-steps`} class="mt-1 ml-[0.4375rem] flex flex-col border-l pl-4">
        {#each steps as step (step.id)}
          <li class="relative flex flex-col gap-1 py-2" data-state={step.state}>
            <span
              class={cn(
                'absolute top-[0.9rem] -left-[1.3125rem] size-2 rounded-full border-2 border-background',
                step.state === 'failed'
                  ? 'bg-destructive'
                  : step.state === 'done'
                    ? 'bg-foreground/40'
                    : step.state === 'running'
                      ? 'bg-foreground'
                      : 'bg-warning',
              )}
              aria-hidden="true"
            ></span>
            <div class="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span class="text-foreground">{step.label}</span>
              <span class={cn('text-xs', toneOf(step.state))}>
                {#if step.state === 'running'}<span class="motion-reduce:hidden"
                    ><Spinner label={null} class="mr-1 align-[-0.125em]" /></span
                  >{/if}{toolStepStateWord(step.state)}
              </span>
              {#if duration(step.durationMs)}
                <span class="text-xs text-muted-foreground tabular-nums"
                  >{duration(step.durationMs)}</span
                >
              {/if}
            </div>
            {#if step.detail}
              <p
                class={cn(
                  'text-xs text-pretty',
                  step.state === 'failed' ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {step.detail}
              </p>
            {/if}
            {#if result && step.state === 'done'}<div class="pt-1">{@render result(step)}</div>{/if}
          </li>
        {/each}
      </ol>
    {/if}
  </div>
{/if}
