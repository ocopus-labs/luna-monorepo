<script lang="ts" module>
  import type { HTMLInputAttributes } from 'svelte/elements';

  export type MoneyInputProps = Omit<HTMLInputAttributes, 'type' | 'value' | 'inputmode'> & {
    /** A decimal string (`'149.50'`), never a number. `''` = empty. */
    value?: string;
    /** ISO 4217 code; sets the symbol and the decimal places allowed. */
    currency?: string;
    locale?: string;
    /**
     * Off (the default): a typed minus stays in the field, which is marked
     * invalid with "Can't be below 0" (CQ-1); the value keeps the minus so
     * the form's validation refuses it too. Never dropped silently.
     */
    allowNegative?: boolean;
    /**
     * Decimal places allowed, overriding the currency's (a supplier price per
     * gram is quoted to 4 dp: ₹0.0425). Totals stay at the currency's digits.
     */
    decimals?: number;
    ref?: HTMLInputElement | null;
  };
</script>

<script lang="ts">
  import { cn } from '../utils';
  import { inputClass } from '../input/Input.svelte';
  import { getFieldContext, mergeDescribedBy } from '../field/context';
  import { m } from '@ocopus/i18n/messages';
  import {
    finishMoneyInput,
    moneyBelowZero,
    moneyMinorDigits,
    moneySymbol,
    sanitizeMoneyInput,
  } from './sanitize';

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
    decimals,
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
  const uid = $props.id();
  const belowZeroId = `${uid}-below-zero`;
  const belowZero = $derived(moneyBelowZero(value ?? '', allowNegative));
  // The field's own error (the form saying the same) wins over this one.
  const showBelowZero = $derived(belowZero && !field?.invalid);
  const ownDescribedBy = $derived(
    [describedBy, showBelowZero ? belowZeroId : null].filter(Boolean).join(' ') || undefined,
  );
  const digits = $derived(decimals ?? moneyMinorDigits(currency));
  const symbol = $derived(moneySymbol(currency, locale));
  const label = $derived(
    ariaLabel ? `${ariaLabel} (${currency})` : field ? undefined : `Amount (${currency})`,
  );

  function handleInput(event: Event & { currentTarget: EventTarget & HTMLInputElement }) {
    const input = event.currentTarget;
    const clean = sanitizeMoneyInput(input.value, digits);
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

<!-- data-private: an amount is never in a session recording (PostHog plan §1.10). -->
<div class={cn('flex w-full flex-col gap-1', className as string)} data-private>
  <div class="relative w-full">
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
      aria-describedby={mergeDescribedBy(field, ownDescribedBy)}
      aria-invalid={ariaInvalid ?? (field?.invalid || belowZero || undefined)}
      required={required ?? (field?.required || undefined)}
      disabled={disabled ?? (field?.disabled || undefined)}
      class={cn(inputClass, 'tabular-nums', symbol.length > 1 ? 'pl-12' : 'pl-7')}
      oninput={handleInput}
      onblur={handleBlur}
      {...rest}
    />
  </div>
  {#if showBelowZero}
    <p id={belowZeroId} class="text-sm font-medium text-destructive">{m.ui_money_below_zero()}</p>
  {/if}
</div>
