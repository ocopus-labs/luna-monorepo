<script lang="ts" module>
  export type ApprovalState =
    | 'awaiting'
    | 'sending'
    /** Answered here, waiting for the turn's other approvals before it goes. */
    | 'queued'
    | 'running'
    /** Approved, but no result was stored (the turn was cut before it). */
    | 'unrecorded'
    | 'done'
    | 'declined'
    | 'failed'
    | 'answered-elsewhere'
    | 'not-answerable';

  export interface ApprovalDetail {
    label: string;
    value: string;
  }

  /**
   * The approve button's label from the server's consequence text: the
   * sentence up to its first parenthesis or full stop ("Cancel order ORD-1043
   * (₹1,240, table 6)" → "Cancel order ORD-1043"), else "Run <tool label>".
   */
  export function approveLabel(consequence: string | undefined, toolLabel: string): string {
    const text = (consequence ?? '').trim();
    if (!text) return `Run ${toolLabel}`;
    const cut = (text.split(/\s*[(:.]\s|\s*\(|\.$/)[0] ?? '').trim();
    return cut.length > 0 && cut.length <= 48 ? cut : `Run ${toolLabel}`;
  }
</script>

<script lang="ts">
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * One proposed write, waiting for a yes (assistant brief §5.4): the only
   * boxed object in a thread. The heading is the server's consequence text,
   * verbatim. "Don't do it" comes first in the DOM and takes focus; the
   * approve button names the action. There is no "approve all", no "always
   * allow", no timer, and Enter on the card does nothing. Once answered the
   * card collapses to a row.
   */
  interface Props {
    consequence: string;
    toolLabel: string;
    severity?: 'high' | 'medium';
    details?: ApprovalDetail[];
    state?: ApprovalState;
    /** For `queued`: the answer given. */
    approved?: boolean;
    /** "14:32", already in the business timezone. */
    answeredAt?: string | null;
    /** Server error after an approval failed. */
    error?: string | null;
    /** Move focus to "Don't do it" when the card appears. */
    autofocus?: boolean;
    onApprove?: () => void;
    onDecline?: () => void;
    class?: string;
  }

  let {
    consequence,
    toolLabel,
    severity = 'medium',
    details = [],
    state: current = 'awaiting',
    approved = true,
    answeredAt = null,
    error = null,
    autofocus = false,
    onApprove,
    onDecline,
    class: className,
  }: Props = $props();

  const uid = $props.id();
  let showDetails = $state(false);
  let declineRef = $state<HTMLElement | null>(null);
  const boxed = $derived(current === 'awaiting' || current === 'sending');
  const sending = $derived(current === 'sending');
  const at = $derived(answeredAt ? ` · ${answeredAt}` : '');

  $effect(() => {
    if (autofocus && current === 'awaiting' && declineRef)
      declineRef.focus({ preventScroll: true });
  });

  function swallowEnter(event: KeyboardEvent) {
    if (event.key === 'Enter' && event.target === event.currentTarget) event.preventDefault();
  }
</script>

{#if boxed}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    role="group"
    aria-labelledby={`${uid}-title`}
    aria-busy={sending || undefined}
    onkeydown={swallowEnter}
    data-testid="approval-card"
    data-state={current}
    class={cn('flex flex-col gap-3 rounded-xl border bg-card p-4', className)}
  >
    <div class="flex flex-col gap-1">
      <p class="text-xs font-medium text-muted-foreground">Waiting for your answer</p>
      <h3 id={`${uid}-title`} class="text-base font-semibold text-pretty text-foreground">
        {consequence || `Run ${toolLabel}`}
      </h3>
      {#if severity === 'high'}
        <p
          class="mt-1 inline-flex items-center gap-1.5 self-start rounded-md bg-warning-soft px-2 py-1 text-sm text-warning-soft-foreground"
        >
          <Icon name="warning" size={16} />This can't be undone.
        </p>
      {/if}
    </div>

    {#if details.length > 0}
      <div class="flex flex-col">
        <button
          type="button"
          class="-mx-2 inline-flex min-h-11 items-center gap-1.5 self-start rounded-lg px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          aria-expanded={showDetails}
          aria-controls={`${uid}-details`}
          onclick={() => (showDetails = !showDetails)}
        >
          <Icon
            name="chevron-right"
            size={16}
            class={cn(
              'transition-transform motion-reduce:transition-none',
              showDetails && 'rotate-90',
            )}
          />Details
        </button>
        {#if showDetails}
          <dl id={`${uid}-details`} class="mt-1 flex flex-col divide-y border-y text-sm">
            {#each details as d, i (i)}
              <div class="grid grid-cols-[minmax(7rem,30%)_1fr] gap-3 py-2">
                <dt class="text-muted-foreground">{d.label}</dt>
                <dd class="break-words text-foreground">{d.value}</dd>
              </div>
            {/each}
          </dl>
        {/if}
      </div>
    {/if}

    <div class="flex flex-wrap items-center gap-2 pt-1">
      <Button
        bind:ref={declineRef}
        variant="outline"
        disabled={sending}
        onclick={() => onDecline?.()}
      >
        Don't do it
      </Button>
      <Button
        variant={severity === 'high' ? 'destructive' : 'secondary'}
        disabled={sending}
        onclick={() => onApprove?.()}
      >
        {approveLabel(consequence, toolLabel)}
      </Button>
      {#if sending}<span class="text-sm text-muted-foreground" role="status">Sending…</span>{/if}
    </div>
  </div>
{:else}
  <p
    data-testid="approval-row"
    data-state={current}
    class={cn(
      'flex flex-wrap items-center gap-x-2 gap-y-1 border-l-2 py-1 pl-3 text-sm',
      current === 'failed' ? 'border-destructive' : 'border-border',
      current === 'not-answerable' ? 'text-muted-foreground' : 'text-foreground',
      className,
    )}
  >
    <span class="font-medium">{consequence || `Run ${toolLabel}`}</span>
    <span class="text-muted-foreground">
      {#if current === 'queued'}
        You {approved ? 'approved' : 'declined'} · Answer the other action to continue
      {:else if current === 'running'}
        You approved{at} · Running…
      {:else if current === 'unrecorded'}
        You approved{at} · Result not recorded. Check before trying again.
      {:else if current === 'done'}
        You approved{at} · Done
      {:else if current === 'declined'}
        You declined{at}
      {:else if current === 'failed'}
        You approved{at} · <span class="text-destructive">Failed{error ? `: ${error}` : ''}</span>
      {:else if current === 'answered-elsewhere'}
        This was already answered
      {:else}
        Not answered in this copy
      {/if}
    </span>
  </p>
{/if}
