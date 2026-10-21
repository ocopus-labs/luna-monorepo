<script lang="ts">
  import { PinInput, REGEXP_ONLY_DIGITS } from 'bits-ui';
  import { cn } from '../utils';
  import { getFieldContext, mergeDescribedBy } from '../field/context';

  /**
   * A one-time code (PRD 00 §13.1 OtpInput; PRD 01 §8). One real
   * `<input autocomplete="one-time-code">` sits under the cells, so paste,
   * password managers and OS code autofill all work, screen readers hear a
   * single labelled field, and arrow keys / backspace behave like a text box.
   * Pasted text is reduced to its digits ("123 456", "123-456" both work).
   */
  interface Props {
    value?: string;
    /** Number of cells (6 for every code at launch). */
    length?: number;
    disabled?: boolean;
    /** Called once every cell is filled. */
    onComplete?: (value: string) => void;
    name?: string;
    id?: string;
    autofocus?: boolean;
    'aria-describedby'?: string;
    'aria-invalid'?: boolean;
    ref?: HTMLInputElement | null;
    class?: string;
  }

  let {
    value = $bindable(''),
    length = 6,
    disabled,
    onComplete,
    name,
    id,
    autofocus = false,
    'aria-describedby': describedBy,
    'aria-invalid': ariaInvalid,
    ref = $bindable(null),
    class: className,
  }: Props = $props();

  const field = getFieldContext();
  const invalid = $derived(ariaInvalid ?? field?.invalid ?? false);
  const digitsOnly = (text: string) => text.replace(/\D/g, '').slice(0, length);

  $effect(() => {
    if (autofocus && ref) ref.focus();
  });
</script>

<!-- data-private: a code is never in a session recording (PostHog plan §1.10). -->
<div class="contents" data-private>
  <PinInput.Root
    bind:value
    bind:inputRef={ref}
    maxlength={length}
    pattern={REGEXP_ONLY_DIGITS}
    inputmode="numeric"
    autocomplete="one-time-code"
    pasteTransformer={digitsOnly}
    pushPasswordManagerStrategy="none"
    inputId={id ?? field?.controlId}
    {name}
    disabled={disabled ?? field?.disabled}
    required={field?.required || undefined}
    aria-describedby={mergeDescribedBy(field, describedBy)}
    aria-invalid={invalid || undefined}
    onComplete={() => onComplete?.(value)}
    class={cn('group/otp flex w-fit items-center has-disabled:opacity-60', className)}
  >
    {#snippet children({ cells })}
      <div class="flex gap-2">
        {#each cells as cell, i (i)}
          <PinInput.Cell
            {cell}
            class={cn(
              'relative flex h-13 w-11 items-center justify-center rounded-lg border bg-card',
              'text-2xl font-medium text-foreground tabular-nums shadow-xs transition-[border-color,box-shadow] duration-150 sm:w-12',
              invalid ? 'border-destructive' : 'border-input',
              cell.isActive &&
                (invalid
                  ? 'outline-2 outline-offset-0 outline-destructive/40'
                  : 'border-ring outline-2 outline-offset-0 outline-ring/40'),
            )}
          >
            {cell.char ?? ''}
            {#if cell.hasFakeCaret}
              <span
                class="pointer-events-none absolute inset-0 flex items-center justify-center"
                aria-hidden="true"
              >
                <span class="h-6 w-px bg-foreground motion-safe:animate-caret-blink"></span>
              </span>
            {/if}
          </PinInput.Cell>
          {#if length === 6 && i === 2}
            <span class="flex w-2 items-center justify-center" aria-hidden="true">
              <span class="h-px w-2 bg-border"></span>
            </span>
          {/if}
        {/each}
      </div>
    {/snippet}
  </PinInput.Root>
</div>
