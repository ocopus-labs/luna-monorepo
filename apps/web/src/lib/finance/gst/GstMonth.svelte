<script lang="ts">
  import { financialYearLabel, monthName, shiftMonth } from '@ocopus/client-core';
  import { IconButton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The GST month (UI-4c, shared by the summary and the returns):
   * `‹ September 2026 ›` with the financial year under it. 44 px steps; the
   * next month stops at the current one.
   */
  interface Props {
    /** `YYYY-MM` on screen. */
    month: string;
    /** `YYYY-MM` today, business calendar. */
    thisMonth: string;
    fyStartMonth: number;
    onchange: (month: string) => void;
  }
  let { month, thisMonth, fyStartMonth, onchange }: Props = $props();
</script>

<div class="flex items-center gap-1" role="group" aria-label={m.finance_month()}>
  <IconButton
    icon="chevron-left"
    label={m.finance_prev_month()}
    variant="ghost"
    class="size-11"
    onclick={() => onchange(shiftMonth(month, -1))}
  />
  <span class="flex min-w-36 flex-col items-center text-center" aria-live="polite">
    <span class="text-[0.9375rem] font-medium text-foreground tabular-nums">{monthName(month)}</span
    >
    <span class="text-xs text-muted-foreground"
      >{financialYearLabel(`${month}-01`, fyStartMonth)}</span
    >
  </span>
  <IconButton
    icon="chevron-right"
    label={m.finance_next_month()}
    variant="ghost"
    class="size-11"
    disabled={month >= thisMonth}
    onclick={() => onchange(shiftMonth(month, 1))}
  />
</div>
