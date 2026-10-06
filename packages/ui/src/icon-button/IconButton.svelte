<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/registry';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import { cn } from '../utils';
  import { buttonVariants, type ButtonVariant } from '../button/variants';

  /**
   * An icon-only button. `label` is required: it is the accessible name
   * (`aria-label`) and the native tooltip, so an icon button can never ship
   * unlabelled.
   */
  interface Props extends Omit<HTMLButtonAttributes, 'children' | 'aria-label'> {
    label: string;
    icon?: IconName;
    variant?: ButtonVariant;
    /** `md` is 44 px; `sm` draws 36 px with a 44 px hit area; `touch` is 48 px. */
    size?: 'sm' | 'md' | 'touch';
    ref?: HTMLButtonElement | null;
    children?: Snippet;
  }

  let {
    label,
    icon,
    variant = 'ghost',
    size = 'md',
    ref = $bindable(null),
    type = 'button',
    class: className,
    children,
    ...rest
  }: Props = $props();

  const sizeClass = $derived(
    size === 'sm' ? 'icon-sm' : size === 'touch' ? 'touch' : ('icon' as const),
  );
</script>

<button
  bind:this={ref}
  {type}
  aria-label={label}
  title={label}
  class={cn(buttonVariants({ variant, size: sizeClass }), size === 'touch' && 'px-0', className)}
  {...rest}
>
  {#if icon}<Icon name={icon} />{/if}
  {@render children?.()}
</button>
