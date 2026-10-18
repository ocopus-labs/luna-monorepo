<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import Icon from '../icons/Icon.svelte';
  import Input from '../input/Input.svelte';
  import { Popover } from '../popover';
  import { cn } from '../utils';

  /**
   * A day picker for day-first screens (tables-brief §5.1; T08):
   * ‹ Tue 7 Oct › with a calendar popover and a "Today" link when off today.
   * Values are business-timezone date keys (`YYYY-MM-DD`); the caller passes
   * the label formatter, so the zone stays the business's, never the
   * browser's (FND-FR-83).
   */
  interface Props {
    value: string;
    today: string;
    /** "Tue 7 Oct" for a date key. */
    format: (key: string) => string;
    onchange: (key: string) => void;
    min?: string;
    /** Last selectable day (finance: today). */
    max?: string;
    class?: string;
  }

  let { value, today, format, onchange, min, max, class: className }: Props = $props();
  let open = $state(false);

  function shift(days: number) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local arithmetic, not state
    const d = new Date(`${value}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    const next = d.toISOString().slice(0, 10);
    if (min && next < min) return;
    if (max && next > max) return;
    onchange(next);
  }
</script>

<div class={cn('flex items-center gap-1', className)} role="group" aria-label={m.ui_date_group()}>
  <IconButton
    label={m.ui_date_previous()}
    icon="chevron-left"
    variant="ghost"
    onclick={() => shift(-1)}
    disabled={!!min && value <= min}
  />
  <Popover.Root bind:open>
    <Popover.Trigger>
      {#snippet child({ props })}
        <Button {...props} variant="ghost" class="min-w-32 gap-2 px-3 tabular-nums">
          <Icon name="date" size={16} class="text-muted-foreground" />
          {value === today ? m.common_today() : format(value)}
          {#if value === today}<span class="text-muted-foreground">· {format(value)}</span>{/if}
        </Button>
      {/snippet}
    </Popover.Trigger>
    <Popover.Content aria-label={m.ui_date_pick()} class="w-64">
      <Input
        type="date"
        aria-label={m.ui_date_label()}
        {value}
        {min}
        {max}
        onchange={(e) => {
          const v = (e.currentTarget as HTMLInputElement).value;
          if (v && (!min || v >= min) && (!max || v <= max)) {
            onchange(v);
            open = false;
          }
        }}
      />
    </Popover.Content>
  </Popover.Root>
  <IconButton
    label={m.ui_date_next()}
    icon="chevron-right"
    variant="ghost"
    onclick={() => shift(1)}
    disabled={!!max && value >= max}
  />
  {#if value !== today}
    <Button variant="ghost" size="sm" class="text-primary" onclick={() => onchange(today)}
      >{m.common_today()}</Button
    >
  {/if}
</div>
