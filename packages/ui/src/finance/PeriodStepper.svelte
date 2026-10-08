<script lang="ts">
  import Button from '../button/Button.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import Icon from '../icons/Icon.svelte';
  import Input from '../input/Input.svelte';
  import { Field } from '../field';
  import { Popover } from '../popover';
  import { cn } from '../utils';

  /**
   * The finance period control (finance-brief §4): `‹ Today, 8 Oct ›` with a
   * popover of presets and a custom range. The caller owns the period maths
   * (business-timezone date keys) and passes the words; this draws the
   * control and reports intent. Custom is two dates, `from ≤ to`, at most
   * `maxDays`, not after `max`.
   */
  interface Preset {
    id: string;
    label: string;
  }
  interface Props {
    /** The period in words ("Today, 8 Oct"). */
    label: string;
    from: string;
    to: string;
    /** Latest selectable day (today, business zone). */
    max: string;
    presets: readonly Preset[];
    activePreset?: string | null;
    prevDisabled?: boolean;
    nextDisabled?: boolean;
    maxDays?: number;
    onPrev: () => void;
    onNext: () => void;
    onPreset: (id: string) => void;
    onCustom: (from: string, to: string) => void;
    class?: string;
  }

  let {
    label,
    from,
    to,
    max,
    presets,
    activePreset = null,
    prevDisabled = false,
    nextDisabled = false,
    maxDays = 366,
    onPrev,
    onNext,
    onPreset,
    onCustom,
    class: className,
  }: Props = $props();

  let open = $state(false);
  let customFrom = $state('');
  let customTo = $state('');
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      customFrom = from;
      customTo = to;
      error = null;
    }
  });

  function apply() {
    const days =
      Math.round(
        (Date.parse(`${customTo}T00:00:00Z`) - Date.parse(`${customFrom}T00:00:00Z`)) / 86_400_000,
      ) + 1;
    if (!customFrom || !customTo) error = 'Pick both dates.';
    else if (customFrom > customTo) error = 'The start must be on or before the end.';
    else if (customTo > max) error = 'The end can’t be in the future.';
    else if (days > maxDays) error = `Pick ${maxDays} days or fewer.`;
    else {
      error = null;
      open = false;
      onCustom(customFrom, customTo);
    }
  }
</script>

<div class={cn('flex items-center gap-0.5', className)} role="group" aria-label="Period">
  <IconButton
    label="Previous period"
    icon="chevron-left"
    variant="ghost"
    onclick={onPrev}
    disabled={prevDisabled}
  />
  <Popover.Root bind:open>
    <Popover.Trigger>
      {#snippet child({ props })}
        <Button
          {...props}
          variant="ghost"
          class="min-w-0 gap-2 px-2.5 font-medium tabular-nums sm:min-w-44"
        >
          <Icon name="date" size={16} class="text-muted-foreground" />
          <span class="truncate">{label}</span>
          <Icon name="chevron-down" size={16} class="text-muted-foreground" />
        </Button>
      {/snippet}
    </Popover.Trigger>
    <Popover.Content aria-label="Choose a period" class="w-72 p-0">
      <ul class="flex flex-col p-1.5" aria-label="Presets">
        {#each presets as p (p.id)}
          <li>
            <Button
              variant="ghost"
              class={cn(
                'w-full justify-between font-normal',
                activePreset === p.id && 'bg-accent font-medium text-accent-foreground',
              )}
              aria-pressed={activePreset === p.id}
              onclick={() => {
                open = false;
                onPreset(p.id);
              }}
            >
              {p.label}
              {#if activePreset === p.id}<Icon name="check" size={16} />{/if}
            </Button>
          </li>
        {/each}
      </ul>
      <div class="flex flex-col gap-3 border-t p-3">
        <p class="text-[0.8125rem] font-medium text-foreground">Custom range</p>
        <div class="grid grid-cols-2 gap-2">
          <Field.Root invalid={!!error}>
            <Field.Label>From</Field.Label>
            <Input type="date" bind:value={customFrom} {max} />
          </Field.Root>
          <Field.Root invalid={!!error}>
            <Field.Label>To</Field.Label>
            <Input type="date" bind:value={customTo} {max} />
            {#if error}<Field.Error class="text-[0.8125rem]">{error}</Field.Error>{/if}
          </Field.Root>
        </div>

        <Button variant="outline" onclick={apply}>Apply</Button>
      </div>
    </Popover.Content>
  </Popover.Root>
  <IconButton
    label="Next period"
    icon="chevron-right"
    variant="ghost"
    onclick={onNext}
    disabled={nextDisabled}
  />
</div>
