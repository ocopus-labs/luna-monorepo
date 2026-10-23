<script lang="ts" module>
  export interface SelectOption {
    value: string;
    label: string;
    /** Secondary text shown in the list only. */
    hint?: string;
    disabled?: boolean;
    /** The label's own language when it differs from the page (a language picker; WCAG 3.1.2). */
    lang?: string;
    /** The hint's own language. */
    hintLang?: string;
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { Select as SelectPrimitive } from 'bits-ui';
  import { cn } from '../utils';
  import { inputClass } from '../input/Input.svelte';
  import { getFieldContext, mergeDescribedBy } from '../field/context';

  /**
   * Single choice from a short-to-medium list (PRD 00 §13.1 Select). Type to
   * jump (typeahead), arrows to move, Enter to choose. For long or
   * searchable lists use `Combobox`. Inside a `Field.Root` the trigger takes
   * the field's id, so `Field.Label` names it.
   */
  interface Props {
    value?: string;
    options: readonly SelectOption[];
    placeholder?: string;
    name?: string;
    disabled?: boolean;
    required?: boolean;
    onValueChange?: (value: string) => void;
    /** Fires when the list closes, for validate-on-blur. */
    onClose?: () => void;
    id?: string;
    'aria-describedby'?: string;
    /** A name when there's no visible `Field.Label` (toolbar filters). */
    'aria-label'?: string;
    class?: string;
  }

  let {
    value = $bindable(''),
    options,
    placeholder,
    name,
    disabled,
    required,
    onValueChange,
    onClose,
    id,
    'aria-describedby': describedBy,
    'aria-label': ariaLabel,
    class: className,
  }: Props = $props();

  const field = getFieldContext();
  const uid = $props.id();
  const valueId = `${uid}-value`;
  const selected = $derived(options.find((o) => o.value === value));
  const items = $derived(
    options.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled })),
  );
</script>

<SelectPrimitive.Root
  type="single"
  bind:value
  {items}
  {name}
  disabled={disabled ?? field?.disabled}
  required={required ?? field?.required}
  onValueChange={(v) => onValueChange?.(v)}
  onOpenChange={(open) => {
    if (!open) onClose?.();
  }}
>
  <SelectPrimitive.Trigger
    id={id ?? field?.controlId}
    aria-labelledby={field ? `${field.labelId} ${valueId}` : undefined}
    aria-label={field ? undefined : ariaLabel}
    aria-describedby={mergeDescribedBy(field, describedBy)}
    aria-invalid={field?.invalid || undefined}
    class={cn(inputClass, 'cursor-pointer items-center justify-between gap-2 text-left', className)}
  >
    <span id={valueId} lang={selected?.lang} class={cn('truncate', !selected && 'text-muted-foreground')}>
      {selected?.label ?? placeholder ?? m.ui_select_placeholder()}
    </span>
    <Icon name="chevron-down" class="size-4 shrink-0 text-muted-foreground" />
  </SelectPrimitive.Trigger>
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      sideOffset={6}
      class={cn(
        'z-[1000] max-h-(--bits-select-content-available-height) w-(--bits-select-anchor-width) min-w-48',
        'overflow-hidden rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg outline-none',
        'data-[state=open]:animate-fade-in',
      )}
    >
      <SelectPrimitive.Viewport class="max-h-72 overflow-y-auto">
        {#each options as option (option.value)}
          <SelectPrimitive.Item
            value={option.value}
            label={option.label}
            disabled={option.disabled}
            class={cn(
              'relative flex min-h-11 cursor-pointer items-center gap-2 rounded-lg py-2 pr-9 pl-3 text-sm outline-none select-none',
              'data-disabled:cursor-not-allowed data-disabled:opacity-50 data-highlighted:bg-muted',
            )}
          >
            {#snippet children({ selected: isSelected })}
              <span class="flex min-w-0 flex-col">
                <span class="truncate" lang={option.lang}>{option.label}</span>
                {#if option.hint}
                  <span class="truncate text-xs text-muted-foreground" lang={option.hintLang}
                    >{option.hint}</span
                  >
                {/if}
              </span>
              {#if isSelected}
                <Icon name="check" class="absolute right-3 size-4 text-primary" />
              {/if}
            {/snippet}
          </SelectPrimitive.Item>
        {/each}
      </SelectPrimitive.Viewport>
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
</SelectPrimitive.Root>
