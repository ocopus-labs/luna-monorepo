<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';
  import { buttonVariants, type ButtonSize, type ButtonVariant } from '../button/variants';

  /**
   * Copies `value` to the clipboard and says so: the label changes to
   * "Copied" for 2 s and a polite live region announces it. If the clipboard
   * is unavailable the label says "Couldn't copy", so the user knows to copy
   * by hand.
   */
  interface Props {
    value: string;
    /** Visible label, e.g. "Copy key". */
    label?: string;
    /** Accessible name when it differs from the label ("Copy setup key"). */
    'aria-label'?: string;
    variant?: ButtonVariant;
    size?: ButtonSize;
    /** Called after the value reached the clipboard (not on failure). */
    oncopy?: () => void;
    class?: string;
  }

  let {
    value,
    label = 'Copy',
    'aria-label': ariaLabel,
    variant = 'outline',
    size = 'sm',
    oncopy,
    class: className,
  }: Props = $props();

  let state = $state<'idle' | 'copied' | 'failed'>('idle');
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function copy() {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(value);
      state = 'copied';
      oncopy?.();
    } catch {
      state = 'failed';
    }
    timer = setTimeout(() => (state = 'idle'), 2000);
  }

  const shown = $derived(
    state === 'copied' ? 'Copied' : state === 'failed' ? "Couldn't copy" : label,
  );
</script>

<button
  type="button"
  class={cn(buttonVariants({ variant, size }), 'tabular-nums', className)}
  aria-label={ariaLabel}
  onclick={copy}
>
  <Icon name={state === 'copied' ? 'check' : 'copy'} size={16} />
  <span>{shown}</span>
</button>
<span class="sr-only" role="status" aria-live="polite">
  {state === 'copied'
    ? 'Copied to clipboard'
    : state === 'failed'
      ? "Couldn't copy to the clipboard"
      : ''}
</span>
