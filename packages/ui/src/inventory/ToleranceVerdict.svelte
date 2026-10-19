<script lang="ts" module>
  export type ToleranceVerdictValue = 'within' | 'outside' | 'uncounted';
</script>

<script lang="ts">
  import { badgeVariants } from '../badge/variants';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';

  /**
   * A count line's verdict against its tolerance band (inventory-brief §5.4,
   * §9.1): "Within tolerance" is deliberately quiet (muted word, no fill: it
   * was absorbed and needs nothing), "Outside tolerance" is the one that asks
   * for attention (destructive-soft pill), "Not counted" is muted. The word
   * is always there; colour is never the only signal.
   */
  interface Props {
    verdict: ToleranceVerdictValue;
    /** Optional detail after the word ("band ±193 g"). */
    detail?: string | null;
    /** Shorter words ("Within" / "Outside") for tight rows. */
    compact?: boolean;
    class?: string;
  }

  let { verdict, detail = null, compact = false, class: className }: Props = $props();

  const word = $derived(
    verdict === 'within'
      ? compact
        ? m.ui_cc_tolerance_within()
        : m.ui_cc_tolerance_within_long()
      : verdict === 'outside'
        ? compact
          ? m.ui_cc_tolerance_outside()
          : m.ui_cc_tolerance_outside_long()
        : m.ui_cc_not_counted(),
  );
</script>

<span
  class={cn(
    verdict === 'outside'
      ? badgeVariants({ tone: 'destructive' })
      : 'inline-flex h-6 shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground',
    className,
  )}
  data-verdict={verdict}
>
  <span
    class={cn(
      'size-1.5 rounded-full',
      verdict === 'outside'
        ? 'bg-current'
        : verdict === 'within'
          ? 'bg-success'
          : 'border border-current',
    )}
    aria-hidden="true"
  ></span>
  {word}
  {#if detail}<span class="font-normal opacity-80">· {detail}</span>{/if}
</span>
