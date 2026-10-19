<script lang="ts" module>
  export type StatusStepTone = 'done' | 'success' | 'destructive' | 'waiting';

  export interface StatusStep {
    id: string;
    /** "Added", "Approved", "Rejected: duplicate bill", "Waiting for approval". */
    label: string;
    /** "3 Oct, 10:12 by Asha" — preformatted by the caller in the business zone. */
    detail?: string | null;
    /** ISO instant for `<time datetime>`. */
    at?: string | null;
    tone?: StatusStepTone;
  }
</script>

<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';
  import { m } from '@ocopus/i18n/messages';

  /**
   * A record's status history (finance-brief §5.3, Mercury): one row per
   * step, oldest first, a rail between them. Done steps have a filled dot,
   * the decision takes its status colour with the word beside it, and an
   * open step ("Waiting for approval") is a hollow dot. No cards.
   */
  interface Props {
    steps: readonly StatusStep[];
    label?: string;
    class?: string;
  }

  let { steps, label, class: className }: Props = $props();

  const dot = (tone: StatusStepTone | undefined) =>
    tone === 'success'
      ? 'bg-success text-success-foreground'
      : tone === 'destructive'
        ? 'bg-destructive text-destructive-foreground'
        : tone === 'waiting'
          ? 'border-2 border-border bg-background'
          : 'bg-foreground/70';
</script>

<ol aria-label={label ?? m.ui_cc_status_history()} class={cn('flex flex-col', className)}>
  {#each steps as step, i (step.id)}
    <li class="relative flex gap-3 pb-5 last:pb-0">
      {#if i < steps.length - 1}
        <span class="absolute top-6 bottom-0 left-3 w-px bg-border" aria-hidden="true"></span>
      {/if}
      <span
        class={cn(
          'relative flex size-6 shrink-0 items-center justify-center rounded-full',
          dot(step.tone),
        )}
        aria-hidden="true"
      >
        {#if step.tone === 'success'}<Icon name="check" size={16} />{/if}
        {#if step.tone === 'destructive'}<Icon name="close" size={16} />{/if}
      </span>
      <div class="flex min-w-0 flex-col gap-0.5 pt-0.5">
        <p
          class={cn(
            'text-[0.875rem] leading-5 font-medium',
            step.tone === 'waiting' ? 'text-muted-foreground' : 'text-foreground',
            step.tone === 'destructive' && 'text-destructive',
          )}
        >
          {step.label}
        </p>
        {#if step.detail}
          {#if step.at}
            <time
              datetime={step.at}
              class="text-[0.8125rem] leading-5 text-muted-foreground tabular-nums"
              >{step.detail}</time
            >
          {:else}
            <p class="text-[0.8125rem] leading-5 text-muted-foreground">{step.detail}</p>
          {/if}
        {/if}
      </div>
    </li>
  {/each}
</ol>
