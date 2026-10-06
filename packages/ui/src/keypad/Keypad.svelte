<script lang="ts" module>
  export type KeypadKeyValue =
    | '0'
    | '1'
    | '2'
    | '3'
    | '4'
    | '5'
    | '6'
    | '7'
    | '8'
    | '9'
    | '00'
    | 'back';
</script>

<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * A 3 × 4 number pad (pos-redesign-brief §8): 1–9, then `00`, 0 and
   * backspace. It only emits keys; the caller turns them into an amount
   * (minor units) or a PIN. Keys are 64 px tall with 24 px digits. Set
   * `pin` to swap `00` for nothing (a PIN has no double zero).
   */
  interface Props {
    onKey: (key: KeypadKeyValue) => void;
    /** What the keys type into, for screen readers ("Cash received"). */
    label: string;
    pin?: boolean;
    disabled?: boolean;
    class?: string;
  }

  let { onKey, label, pin = false, disabled = false, class: className }: Props = $props();
  const rows: KeypadKeyValue[][] = [
    ['1', '2', '3'],
    ['4', '5', '6'],
    ['7', '8', '9'],
    ['00', '0', 'back'],
  ];
</script>

<div role="group" aria-label="{label} keypad" class={cn('grid grid-cols-3 gap-2', className)}>
  {#each rows.flat() as key (key)}
    {#if key === '00' && pin}
      <span aria-hidden="true"></span>
    {:else}
      <button
        type="button"
        {disabled}
        aria-label={key === 'back' ? 'Delete last digit' : undefined}
        class={cn(
          'flex h-16 cursor-pointer items-center justify-center rounded-xl bg-muted text-2xl font-medium text-foreground tabular-nums',
          'transition-[transform,background-color] duration-100 select-none hover:bg-muted/70 active:scale-[0.97] active:bg-accent',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          'disabled:pointer-events-none disabled:opacity-50 motion-reduce:active:scale-100',
        )}
        onclick={() => onKey(key)}
      >
        {#if key === 'back'}<Icon name="backspace" size={24} />{:else}{key}{/if}
      </button>
    {/if}
  {/each}
</div>
