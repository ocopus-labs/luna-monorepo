<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';
  import { buttonVariants, type ButtonSize, type ButtonVariant } from '../button/variants';

  /**
   * A button that opens the file picker (PRD 00 §13.1 FileDrop, button form).
   * The real `<input type="file">` is visually hidden inside the label, so it
   * keeps native keyboard and screen-reader behaviour; the focus ring is drawn
   * on the visible button.
   */
  interface Props {
    accept?: string;
    multiple?: boolean;
    /**
     * Open the device camera straight away on a phone or tablet (`environment`
     * = the back camera); a desktop ignores it and shows the file picker.
     */
    capture?: 'environment' | 'user';
    disabled?: boolean;
    variant?: ButtonVariant;
    size?: ButtonSize;
    name?: string;
    /** Receives the chosen files; the input is reset so the same file can be picked again. */
    onSelect: (files: File[]) => void;
    'aria-describedby'?: string;
    class?: string;
    children?: Snippet;
  }

  let {
    accept,
    multiple = false,
    capture,
    disabled = false,
    variant = 'outline',
    size = 'md',
    name,
    onSelect,
    'aria-describedby': describedBy,
    class: className,
    children,
  }: Props = $props();
</script>

<label
  class={cn(
    buttonVariants({ variant, size }),
    'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring',
    disabled && 'pointer-events-none opacity-50',
    className,
  )}
  aria-disabled={disabled || undefined}
>
  <input
    type="file"
    class="sr-only"
    {accept}
    {multiple}
    {capture}
    {name}
    {disabled}
    aria-describedby={describedBy}
    onchange={(event) => {
      const input = event.currentTarget;
      const files = [...(input.files ?? [])];
      input.value = '';
      if (files.length) onSelect(files);
    }}
  />
  {@render children?.()}
</label>
