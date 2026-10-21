<script lang="ts">
  import { dateLocale } from '@ocopus/i18n';
  import type { GuestDayHours } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '@ocopus/ui';
  import { i18n } from '$lib/i18n/locale.svelte';

  /**
   * The week's opening hours (the business home, CX2): Monday first, today
   * in the foreground and named for screen readers, times in the guest's
   * language with Western digits ("सोमवार 11 am – 11 pm").
   */
  interface Props {
    hours: readonly GuestDayHours[];
    timeZone: string;
    class?: string;
  }

  let { hours, timeZone, class: className }: Props = $props();

  const today = $derived.by(() => {
    try {
      return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone }).format(new Date());
    } catch {
      return new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date());
    }
  });
  const tag = $derived(dateLocale(i18n.locale));
  const dayFormat = $derived(new Intl.DateTimeFormat(tag, { weekday: 'long', timeZone: 'UTC' }));
  const timeFormat = $derived(new Intl.DateTimeFormat(tag, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }));
  const hourFormat = $derived(new Intl.DateTimeFormat(tag, { hour: 'numeric', timeZone: 'UTC' }));
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  /** 2024-01-01 was a Monday. */
  const dayName = (day: string) => dayFormat.format(new Date(Date.UTC(2024, 0, 1 + DAYS.indexOf(day))));
  /** "11:00" → "11 am", "13:30" → "1:30 pm". */
  function clock(t: string): string {
    const [h = 0, min = 0] = t.split(':').map(Number);
    const at = new Date(Date.UTC(2024, 0, 1, h, min));
    return (min ? timeFormat : hourFormat)
      .format(at)
      .replace(/\s?([AaPp])\.?\s?[Mm]\.?$/, (_, x: string) => ` ${x.toLowerCase()}m`);
  }
</script>

<dl class={cn('text-[0.9375rem]', className)}>
  {#each hours as d (d.day)}
    <div
      class={cn(
        'flex justify-between gap-4 py-1.5',
        d.day === today ? 'font-semibold text-foreground' : 'text-muted-foreground',
      )}
    >
      <dt>
        {dayName(d.day)}{#if d.day === today}<span class="sr-only">, {m.store_info_today()}</span>{/if}
      </dt>
      <dd class="text-right tabular-nums">
        {d.open && d.close ? `${clock(d.open)} – ${clock(d.close)}` : m.store_info_closed()}
      </dd>
    </div>
  {/each}
</dl>
