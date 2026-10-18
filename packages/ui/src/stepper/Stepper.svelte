<script lang="ts" module>
  import { m } from '@ocopus/i18n/messages';
  export type StepState = 'done' | 'skipped' | 'current' | 'upcoming';

  export interface StepperStep {
    id: string;
    label: string;
    state: StepState;
    /** One-line outcome under the label, e.g. "12 tables, 4 seats each". */
    summary?: string | null;
    /** Can be opened from the nav. Defaults to every state except `upcoming`. */
    reachable?: boolean;
  }

  /** Each state's words, read in the current UI language. */
  export const STEP_STATE_LABELS: Readonly<Record<StepState, string>> = {
    get done() {
      return m.ui_stepper_done();
    },
    get skipped() {
      return m.ui_stepper_skipped();
    },
    get current() {
      return m.ui_stepper_current();
    },
    get upcoming() {
      return m.ui_stepper_upcoming();
    },
  };
</script>

<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * Wizard steps by id (PRD 00 §13.1 Stepper; PRD 02 ONB-FR-03/-29). An
   * ordered list with `aria-current="step"` on the current step. Every state
   * has a text label next to its icon. Reached steps are buttons that call
   * `onSelect`; steps not reached yet are plain text and can't be clicked.
   */
  interface Props {
    steps: readonly StepperStep[];
    label?: string;
    onSelect?: (id: string) => void;
    class?: string;
  }

  let { steps, label, onSelect, class: className }: Props = $props();
</script>

<nav aria-label={label ?? m.ui_stepper_label()} class={className}>
  <ol class="flex flex-col gap-0.5">
    {#each steps as step, i (step.id)}
      {@const interactive = !!onSelect && (step.reachable ?? step.state !== 'upcoming')}
      <li class="relative" aria-current={step.state === 'current' ? 'step' : undefined}>
        {#if i < steps.length - 1}
          <span
            class={cn(
              'absolute top-10 -bottom-1.5 left-[1.4375rem] w-px',
              step.state === 'done' ? 'bg-primary-ink/40' : 'bg-border',
            )}
            aria-hidden="true"
          ></span>
        {/if}
        <svelte:element
          this={interactive ? 'button' : 'div'}
          role={interactive ? undefined : 'presentation'}
          type={interactive ? 'button' : undefined}
          onclick={interactive ? () => onSelect?.(step.id) : undefined}
          class={cn(
            'relative flex min-h-11 w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left',
            interactive &&
              'cursor-pointer transition-colors duration-150 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
            step.state === 'current' && 'bg-muted',
          )}
        >
          <span
            class={cn(
              'mt-px flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums',
              step.state === 'done' && 'border-primary bg-primary text-primary-foreground',
              step.state === 'skipped' &&
                'border-dashed border-muted-foreground bg-card text-muted-foreground',
              step.state === 'current' &&
                'border-primary bg-card text-primary ring-2 ring-primary/20',
              step.state === 'upcoming' && 'border-border bg-card text-muted-foreground',
            )}
            aria-hidden="true"
          >
            {#if step.state === 'done'}<Icon name="check" class="size-3.5" />
            {:else if step.state === 'skipped'}<Icon name="minus" class="size-3.5" />
            {:else}{i + 1}{/if}
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span
              class={cn(
                'text-sm leading-6 font-medium',
                step.state === 'upcoming' ? 'text-muted-foreground' : 'text-foreground',
              )}
            >
              {step.label}
            </span>
            <span class="truncate text-xs leading-5 text-muted-foreground">
              <span class={cn(step.state === 'current' && 'font-medium text-primary')}
                >{STEP_STATE_LABELS[step.state]}</span
              >{#if step.summary && step.state === 'done'}<span aria-hidden="true" class="px-1"
                  >·</span
                ><span class="sr-only">:</span>{step.summary}{/if}
            </span>
          </span>
        </svelte:element>
      </li>
    {/each}
  </ol>
</nav>
