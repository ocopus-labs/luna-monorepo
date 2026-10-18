<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface TenderOption {
    value: string;
    label: string;
    icon: IconName;
    disabled?: boolean;
  }
</script>

<script lang="ts">
  import { RadioGroup as RadioGroupPrimitive } from 'bits-ui';
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * Tender tiles (pos-redesign-brief §6, U02): 64 px selectable tiles with a
   * 24 px icon and a label, one per payment method. A radio group: one tab
   * stop, arrow keys move and select. Choosing a tile records nothing; it
   * says which payment surface opens first.
   */
  interface Props {
    value?: string;
    options: readonly TenderOption[];
    onValueChange?: (value: string) => void;
    disabled?: boolean;
    'aria-label'?: string;
    class?: string;
  }

  let {
    value = $bindable(''),
    options,
    onValueChange,
    disabled,
    'aria-label': ariaLabel,
    class: className,
  }: Props = $props();
</script>

<RadioGroupPrimitive.Root
  bind:value
  {onValueChange}
  {disabled}
  orientation="horizontal"
  aria-label={ariaLabel ?? m.ui_tender_label()}
  class={cn('grid auto-cols-fr grid-flow-col gap-2', className)}
>
  {#each options as option (option.value)}
    <RadioGroupPrimitive.Item
      value={option.value}
      disabled={option.disabled}
      class={cn(
        'flex h-16 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl bg-card px-1 shadow-xs ring-1 ring-border/60',
        'text-[0.8125rem] font-medium text-muted-foreground transition-[background-color,box-shadow,color] outline-none',
        'hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        'data-[state=checked]:bg-accent data-[state=checked]:font-semibold data-[state=checked]:text-accent-foreground data-[state=checked]:shadow-none data-[state=checked]:ring-primary/30',
        'data-disabled:cursor-not-allowed data-disabled:opacity-50',
      )}
    >
      {#snippet children({ checked })}
        <Icon
          name={option.icon}
          variant={checked ? 'duotone' : 'linear'}
          size={24}
          class={checked ? 'text-primary' : ''}
        />
        <span class="max-w-full truncate">{option.label}</span>
      {/snippet}
    </RadioGroupPrimitive.Item>
  {/each}
</RadioGroupPrimitive.Root>
