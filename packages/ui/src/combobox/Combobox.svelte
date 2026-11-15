<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { Combobox as ComboboxPrimitive } from 'bits-ui';
  import { untrack } from 'svelte';
  import { cn } from '../utils';
  import { inputClass } from '../input/Input.svelte';
  import { getFieldContext, mergeDescribedBy } from '../field/context';
  import type { SelectOption } from '../select/Select.svelte';

  /**
   * Single choice from a long list with type-to-filter (PRD 00 §13.1
   * Combobox; used for time zones and states). Matching is
   * case-insensitive on the label and the hint. Async search callers pass
   * `onSearch` and supply the already-filtered `options`.
   *
   * The input text follows `value` whenever the list is closed: the chosen
   * option's label, or empty once the caller resets `value` to '' (an "add
   * a line" picker that clears itself after each pick). Free text typed but
   * not picked is dropped on close, as in a select.
   */
  interface Props {
    value?: string;
    options: readonly SelectOption[];
    placeholder?: string;
    emptyText?: string;
    name?: string;
    disabled?: boolean;
    required?: boolean;
    onValueChange?: (value: string) => void;
    /** Server-side search: when set, the component stops filtering locally. */
    onSearch?: (query: string) => void;
    onClose?: () => void;
    /** Cap on rendered rows (long lists stay fast). */
    limit?: number;
    id?: string;
    'aria-describedby'?: string;
    class?: string;
  }

  let {
    value = $bindable(''),
    options,
    placeholder,
    emptyText,
    name,
    disabled,
    required,
    onValueChange,
    onSearch,
    onClose,
    limit = 100,
    id,
    'aria-describedby': describedBy,
    class: className,
  }: Props = $props();

  const field = getFieldContext();
  let query = $state('');
  let open = $state(false);
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label;
  // bits-ui takes `inputValue` one way, so this mirrors what the input shows
  // (typed text, the picked label): a change here always reaches the input.
  let inputValue = $state(untrack(() => labelOf(value) ?? ''));

  // Tracks `value` and `open` only: the text is the user's while they type.
  $effect(() => {
    const v = value;
    if (open) return;
    untrack(() => syncInput(v));
  });
  function syncInput(v: string) {
    if (!v) {
      if (inputValue === '' && query === '') return;
      inputValue = '';
      query = '';
      onSearch?.('');
      return;
    }
    // An async list may not hold the value yet: keep what's shown.
    const label = labelOf(v);
    if (label !== undefined && inputValue !== label) inputValue = label;
  }

  const filtered = $derived.by(() => {
    if (onSearch || !query.trim()) return options.slice(0, limit);
    const q = query.trim().toLowerCase();
    return options
      .filter((o) => o.label.toLowerCase().includes(q) || o.hint?.toLowerCase().includes(q))
      .slice(0, limit);
  });
</script>

<ComboboxPrimitive.Root
  type="single"
  bind:value
  bind:open
  {inputValue}
  {name}
  items={options.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled }))}
  disabled={disabled ?? field?.disabled}
  required={required ?? field?.required}
  onValueChange={(v) => {
    query = '';
    inputValue = labelOf(v) ?? inputValue;
    onValueChange?.(v);
  }}
  onOpenChange={(isOpen) => {
    if (!isOpen) {
      query = '';
      onClose?.();
    }
  }}
>
  <div class={cn('relative', className)}>
    <ComboboxPrimitive.Input
      id={id ?? field?.controlId}
      aria-describedby={mergeDescribedBy(field, describedBy)}
      aria-invalid={field?.invalid || undefined}
      autocomplete="off"
      spellcheck={false}
      placeholder={placeholder ?? m.ui_combobox_placeholder()}
      oninput={(e) => {
        query = e.currentTarget.value;
        inputValue = query;
        onSearch?.(query);
      }}
      class={cn(inputClass, 'pr-11')}
    />
    <ComboboxPrimitive.Trigger
      aria-label={m.ui_combobox_show()}
      class="absolute inset-y-0 right-0 flex w-11 cursor-pointer items-center justify-center rounded-r-lg text-muted-foreground hover:text-foreground"
    >
      <Icon name="chevrons-up-down" class="size-4" />
    </ComboboxPrimitive.Trigger>
  </div>
  <ComboboxPrimitive.Portal>
    <ComboboxPrimitive.Content
      sideOffset={6}
      class={cn(
        'z-[1000] max-h-(--bits-combobox-content-available-height) w-(--bits-combobox-anchor-width) min-w-48',
        'overflow-hidden rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg outline-none',
        'data-[state=open]:animate-fade-in',
      )}
    >
      <ComboboxPrimitive.Viewport class="max-h-72 overflow-y-auto">
        {#each filtered as option (option.value)}
          <ComboboxPrimitive.Item
            value={option.value}
            label={option.label}
            disabled={option.disabled}
            class="relative flex min-h-11 cursor-pointer items-center gap-2 rounded-lg py-2 pr-9 pl-3 text-sm outline-none select-none data-disabled:cursor-not-allowed data-disabled:opacity-50 data-highlighted:bg-muted"
          >
            {#snippet children({ selected: isSelected })}
              <span class="flex min-w-0 flex-col">
                <span class="truncate">{option.label}</span>
                {#if option.hint}
                  <span class="truncate text-xs text-muted-foreground">{option.hint}</span>
                {/if}
              </span>
              {#if isSelected}
                <Icon name="check" class="absolute right-3 size-4 text-primary" />
              {/if}
            {/snippet}
          </ComboboxPrimitive.Item>
        {:else}
          <p class="px-3 py-3 text-sm text-muted-foreground">
            {emptyText ?? m.ui_combobox_empty()}
          </p>
        {/each}
      </ComboboxPrimitive.Viewport>
    </ComboboxPrimitive.Content>
  </ComboboxPrimitive.Portal>
</ComboboxPrimitive.Root>
