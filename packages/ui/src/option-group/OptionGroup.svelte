<script lang="ts" module>
  export interface OptionChoice {
    value: string;
    label: string;
    /** A muted second line (the price delta, "+₹40"); omit when free. */
    detail?: string;
    disabled?: boolean;
    /**
     * Round options only: a colour class (`bg-chart-3`) drawn as a swatch in
     * place of the label, which stays the accessible name (template colours).
     */
    swatch?: string;
    /**
     * `warning`: still pickable but flagged (out of stock): a dashed warning
     * ring and the detail line in the warning colour, so it never looks the
     * same as an available option. Say why in `detail` too (not colour alone).
     */
    tone?: 'warning';
  }
</script>

<script lang="ts">
  import { RadioGroup as RadioGroupPrimitive } from 'bits-ui';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * The one modifier control (pos-redesign-brief §7): 56 px tall, at least
   * 112 px wide, a label and an optional price line. `mode="single"` is a
   * radio group (one tab stop, arrows move and select); `mode="multi"` is a
   * row of toggles with a check. A selected option has a soft primary
   * surface and a primary border; a disabled one stays visible.
   * `size="round"` draws 48 px round buttons for short labels (S / M / L),
   * as on an expanding tile (U01).
   */
  interface Props {
    mode: 'single' | 'multi';
    options: readonly OptionChoice[];
    /** Single: the chosen value. Multi: the chosen values. */
    value: string | readonly string[];
    onChange: (value: string) => void;
    'aria-label'?: string;
    'aria-labelledby'?: string;
    'aria-describedby'?: string;
    size?: 'regular' | 'round';
    /** `grid`: equal-width tiles filling the row (2–4 columns by width). */
    layout?: 'wrap' | 'grid';
    class?: string;
  }

  let {
    mode,
    options,
    value,
    onChange,
    'aria-label': ariaLabel,
    'aria-labelledby': labelledBy,
    'aria-describedby': describedBy,
    size = 'regular',
    layout = 'wrap',
    class: className,
  }: Props = $props();

  const chosen = (v: string) => (Array.isArray(value) ? value.includes(v) : value === v);
  const itemClass = (on: boolean, tone?: 'warning') =>
    cn(
      'relative flex cursor-pointer items-center justify-center border text-foreground transition-colors outline-none select-none',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
      'disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50',
      size === 'round'
        ? 'size-12 rounded-full text-sm font-medium'
        : 'min-h-14 min-w-28 flex-col items-start justify-center gap-0.5 rounded-2xl px-3.5 py-2 pr-9 text-left',
      on
        ? 'border-transparent bg-accent text-accent-foreground ring-1 ring-primary/30'
        : tone === 'warning'
          ? 'border-dashed border-warning/60 bg-warning-soft/50 hover:bg-warning-soft'
          : 'border-transparent bg-card shadow-xs ring-1 ring-border/60 hover:shadow-sm',
    );

  // Tiles fill the row instead of leaving empty columns: two options take
  // the row in halves, three in thirds; four or more wrap at 2–4 columns by
  // width. A lone option keeps a half-width tile.
  const gridClass = $derived(
    layout !== 'grid' || size === 'round'
      ? 'flex flex-wrap gap-2'
      : options.length <= 2
        ? 'grid grid-cols-2 gap-2'
        : options.length === 3
          ? 'grid grid-cols-2 gap-2 @[26rem]:grid-cols-3'
          : 'grid grid-cols-2 gap-2 @[26rem]:grid-cols-3 @[38rem]:grid-cols-4',
  );
</script>

{#snippet body(option: OptionChoice, on: boolean)}
  {#if size === 'round' && option.swatch}
    <span class={cn('size-5 rounded-full', option.swatch)} aria-hidden="true"></span>
    <span class="sr-only">{option.label}</span>
  {:else if size === 'round'}
    {option.label}
  {:else}
    <span class="text-[0.9375rem] leading-5 font-medium">{option.label}</span>
    {#if on}
      <span
        class="absolute top-1/2 right-3 flex size-5 -translate-y-1/2 items-center justify-center rounded-full bg-primary text-primary-foreground"
        aria-hidden="true"
      >
        <Icon name="check" size={16} class="size-3.5" />
      </span>
    {/if}
    {#if option.detail}
      <span
        class={cn(
          'text-[0.8125rem] leading-[1.125rem] tabular-nums',
          on
            ? 'text-accent-foreground'
            : option.tone === 'warning'
              ? 'font-medium text-warning-soft-foreground'
              : 'text-muted-foreground',
        )}
        data-tone={option.tone}>{option.detail}</span
      >
    {/if}
  {/if}
{/snippet}

{#if mode === 'single'}
  <RadioGroupPrimitive.Root
    value={typeof value === 'string' ? value : ''}
    onValueChange={(v) => v && onChange(v)}
    orientation="horizontal"
    aria-label={ariaLabel}
    aria-labelledby={ariaLabel ? undefined : labelledBy}
    aria-describedby={describedBy}
    class={cn(gridClass, className)}
  >
    {#each options as option (option.value)}
      <RadioGroupPrimitive.Item
        value={option.value}
        disabled={option.disabled}
        class={itemClass(chosen(option.value), option.tone)}
        aria-label={option.detail ? `${option.label}, ${option.detail}` : undefined}
      >
        {@render body(option, chosen(option.value))}
      </RadioGroupPrimitive.Item>
    {/each}
  </RadioGroupPrimitive.Root>
{:else}
  <div
    role="group"
    aria-label={ariaLabel}
    aria-labelledby={ariaLabel ? undefined : labelledBy}
    aria-describedby={describedBy}
    class={cn(gridClass, className)}
  >
    {#each options as option (option.value)}
      {@const on = chosen(option.value)}
      <button
        type="button"
        aria-pressed={on}
        disabled={option.disabled}
        aria-label={option.detail ? `${option.label}, ${option.detail}` : undefined}
        class={itemClass(on, option.tone)}
        onclick={() => onChange(option.value)}
      >
        {@render body(option, on)}
      </button>
    {/each}
  </div>
{/if}
