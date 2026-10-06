<script lang="ts" module>
  export interface OptionChoice {
    value: string;
    label: string;
    /** A muted second line (the price delta, "+₹40"); omit when free. */
    detail?: string;
    disabled?: boolean;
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
    class: className,
  }: Props = $props();

  const chosen = (v: string) => (Array.isArray(value) ? value.includes(v) : value === v);
  const itemClass = (on: boolean) =>
    cn(
      'relative flex cursor-pointer items-center justify-center border text-foreground transition-colors outline-none select-none',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
      'disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50',
      size === 'round'
        ? 'size-12 rounded-full text-sm font-medium'
        : 'min-h-14 min-w-28 flex-col items-start gap-0.5 rounded-xl px-3.5 py-2 text-left',
      on
        ? 'border-[1.5px] border-primary bg-primary/10'
        : 'border-border bg-card hover:bg-muted/60',
    );
</script>

{#snippet body(option: OptionChoice, on: boolean)}
  {#if size === 'round'}
    {option.label}
  {:else}
    <span class="flex items-center gap-1.5 text-[0.9375rem] leading-5 font-medium">
      {#if mode === 'multi' && on}<Icon name="check" size={16} class="text-primary" />{/if}
      {option.label}
    </span>
    {#if option.detail}
      <span class="text-[0.8125rem] leading-[1.125rem] text-muted-foreground tabular-nums">{option.detail}</span>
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
    class={cn('flex flex-wrap gap-2', className)}
  >
    {#each options as option (option.value)}
      <RadioGroupPrimitive.Item
        value={option.value}
        disabled={option.disabled}
        class={itemClass(chosen(option.value))}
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
    class={cn('flex flex-wrap gap-2', className)}
  >
    {#each options as option (option.value)}
      {@const on = chosen(option.value)}
      <button
        type="button"
        aria-pressed={on}
        disabled={option.disabled}
        aria-label={option.detail ? `${option.label}, ${option.detail}` : undefined}
        class={itemClass(on)}
        onclick={() => onChange(option.value)}
      >
        {@render body(option, on)}
      </button>
    {/each}
  </div>
{/if}
