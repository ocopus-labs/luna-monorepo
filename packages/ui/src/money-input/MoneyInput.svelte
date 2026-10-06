<script lang="ts" module>
  import type { HTMLInputAttributes } from 'svelte/elements';

  export type MoneyInputProps = Omit<HTMLInputAttributes, 'type' | 'value' | 'inputmode'> & {
    /** A decimal string (`'149.50'`), never a number. `''` = empty. */
    value?: string;
    /** ISO 4217 code; sets the symbol and the decimal places allowed. */
    currency?: string;
    locale?: string;
    allowNegative?: boolean;
    ref?: HTMLInputElement | null;
  };
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { inputClass } from '../input/Input.svelte';
  import { getFieldContext, mergeDescribedBy } from '../field/context';
  import { finishMoneyInput, moneyMinorDigits, moneySymbol, sanitizeMoneyInput } from './sanitize';

  /**
   * A money field (PRD 00 §13.1): decimal-safe and currency-aware. The value
   * is the typed decimal string, cleaned as you type (digits and one point,
   * at most the currency's minor digits); it is never parsed into a float.
   * The symbol is a visual prefix; the accessible name comes from the Field
   * label (or `aria-label`, which gets the currency code appended when the
   * field has no label).
   */
  let {
    value = $bindable(''),
    currency = 'INR',
    locale = 'en-IN',
    allowNegative = false,
    ref = $bindable(null),
    id,
    class: className,
    'aria-describedby': describedBy,
    'aria-invalid': ariaInvalid,
    'aria-label': ariaLabel,
    required,
    disabled,
    oninput,
    onblur,
    ...rest
  }: MoneyInputProps = $props();

  const field = getFieldContext();
  const digits = $derived(moneyMinorDigits(currency));
  const symbol = $derived(moneySymbol(currency, locale));
  const label = $derived(
    ariaLabel ? `${ariaLabel} (${currency})` : field ? undefined : `Amount (${currency})`,
  );

  function handleInput(event: Event & { currentTarget: EventTarget & HTMLInputElement }) {
    const input = event.currentTarget;
    const clean = sanitizeMoneyInput(input.value, digits, allowNegative);
    if (clean !== input.value) input.value = clean;
    value = clean;
    oninput?.(event as never);
  }

  function handleBlur(event: FocusEvent & { currentTarget: EventTarget & HTMLInputElement }) {
    const done = finishMoneyInput(value ?? '');
    if (done !== value) value = done;
    onblur?.(event as never);
  }
</script>

<div class={cn('relative w-full', className as string)}>
  <span
    aria-hidden="true"
    class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-base text-muted-foreground sm:text-sm"
    data-money-symbol>{symbol}</span
  >
  <input
    bind:this={ref}
    type="text"
    inputmode={digits > 0 ? 'decimal' : 'numeric'}
    autocomplete="off"
    value={value ?? ''}
    id={id ?? field?.controlId}
    aria-label={label}
    aria-describedby={mergeDescribedBy(field, describedBy)}
    aria-invalid={ariaInvalid ?? (field?.invalid || undefined)}
    required={required ?? (field?.required || undefined)}
    disabled={disabled ?? (field?.disabled || undefined)}
    class={cn(inputClass, 'tabular-nums', symbol.length > 1 ? 'pl-12' : 'pl-7')}
    oninput={handleInput}
    onblur={handleBlur}
    {...rest}
  />
</div>
