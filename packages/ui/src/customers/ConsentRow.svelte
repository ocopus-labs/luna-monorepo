<script lang="ts" module>
  export type ConsentRowState = 'granted' | 'withdrawn' | 'unsubscribed' | 'none';
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { m } from '@ocopus/i18n/messages';

  /**
   * One marketing-consent line (customers-brief §5.2, Shopify's "Email
   * subscribed"): a dot and the WORD for the state, then who/how/when in
   * muted text. The colour is never the only signal: Subscribed, Withdrawn,
   * Unsubscribed and No consent are always written out.
   */
  interface Props {
    /** "Email". */
    channel: string;
    state: ConsentRowState;
    /** "since 3 Oct 2026 · recorded by Asha (in person)". Preformatted. */
    detail?: string | null;
    /** Render as a compact inline pair (list cells), no channel label. */
    compact?: boolean;
    class?: string;
  }

  let { channel, state, detail = null, compact = false, class: className }: Props = $props();

  const word = $derived(
    state === 'granted'
      ? m.ui_cc_consent_subscribed()
      : state === 'withdrawn'
        ? m.ui_cc_consent_withdrawn()
        : state === 'unsubscribed'
          ? m.ui_cc_consent_unsubscribed()
          : m.ui_cc_consent_none(),
  );
  const dot = $derived(
    state === 'granted'
      ? 'bg-success'
      : state === 'withdrawn'
        ? 'bg-warning'
        : state === 'unsubscribed'
          ? 'bg-destructive'
          : 'border border-muted-foreground/60 bg-transparent',
  );
</script>

{#if compact}
  <span
    class={cn('inline-flex items-center gap-1.5 text-sm whitespace-nowrap', className)}
    data-consent={state}
  >
    <span class={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden="true"></span>
    <span class={state === 'none' ? 'text-muted-foreground' : 'text-foreground'}>{word}</span>
  </span>
{:else}
  <div class={cn('flex flex-col gap-0.5', className)} data-consent={state}>
    <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.9375rem]">
      <span class="font-medium text-foreground">{channel}</span>
      <span class="inline-flex items-center gap-1.5">
        <span class={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden="true"></span>
        <span class={state === 'none' ? 'text-muted-foreground' : 'text-foreground'}>{word}</span>
      </span>
    </div>
    {#if detail}<p class="text-sm text-muted-foreground">{detail}</p>{/if}
  </div>
{/if}
