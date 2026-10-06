<script lang="ts" module>
  import type { Snippet } from 'svelte';
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from 'svelte/elements';
  import type { ButtonSize, ButtonVariant } from './variants';

  type Common = {
    variant?: ButtonVariant;
    size?: ButtonSize;
    /** Full width. */
    block?: boolean;
    /** Shows a spinner, sets `aria-busy` and blocks clicks. */
    loading?: boolean;
    ref?: HTMLElement | null;
    children?: Snippet;
  };

  /** With `href` it renders a link (the LinkButton case); otherwise a `<button>`. */
  export type ButtonProps = Common &
    (
      | (Omit<HTMLButtonAttributes, 'children'> & { href?: undefined })
      | (Omit<HTMLAnchorAttributes, 'children'> & { href: string; disabled?: boolean })
    );
</script>

<script lang="ts">
  import Spinner from '../spinner/Spinner.svelte';
  import { cn } from '../utils';
  import { buttonVariants } from './variants';

  let {
    variant = 'primary',
    size = 'md',
    block = false,
    loading = false,
    ref = $bindable(null),
    class: className,
    children,
    ...rest
  }: ButtonProps = $props();

  const classes = $derived(cn(buttonVariants({ variant, size, block }), className as string));
</script>

{#if rest.href !== undefined}
  {@const { href, disabled, ...anchor } = rest as HTMLAnchorAttributes & { disabled?: boolean }}
  <a
    bind:this={ref}
    class={classes}
    href={disabled ? undefined : href}
    aria-disabled={disabled || undefined}
    role={disabled ? 'link' : undefined}
    tabindex={disabled ? -1 : undefined}
    {...anchor}
  >
    {@render children?.()}
  </a>
{:else}
  {@const { type = 'button', disabled, ...button } = rest as HTMLButtonAttributes}
  <button
    bind:this={ref}
    class={classes}
    {type}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    {...button}
  >
    {#if loading}<Spinner label={null} />{/if}
    {@render children?.()}
  </button>
{/if}
