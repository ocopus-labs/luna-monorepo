<script lang="ts" generics="T">
  import type { Column } from '@tanstack/table-core';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import Checkbox from '../checkbox/Checkbox.svelte';
  import { Field } from '../field';
  import Icon from '../icons/Icon.svelte';
  import Input from '../input/Input.svelte';
  import { Popover } from '../popover';
  import Select from '../select/Select.svelte';
  import type { ColumnFilterConfig } from './types';

  /**
   * One column's filter control in the toolbar, chosen by `meta.filter.type`.
   * Select and boolean filters are inline selects; multi-select and ranges
   * open a small popover. Every control is labelled with the column's name.
   */
  interface Props {
    column: Column<T, unknown>;
    config: ColumnFilterConfig;
    label: string;
  }

  let { column, config, label }: Props = $props();
  const value = $derived(column.getFilterValue());
  const set = (next: unknown) => column.setFilterValue(next);

  // Text: debounced so typing doesn't refetch per key.
  let text = $derived(typeof value === 'string' ? value : '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onText() {
    clearTimeout(timer);
    timer = setTimeout(() => set(text.trim() || undefined), 300);
  }

  const multi = $derived(Array.isArray(value) ? (value as string[]) : []);
  function toggleMulti(option: string, on: boolean) {
    const next = on ? [...multi, option] : multi.filter((v) => v !== option);
    set(next.length ? next : undefined);
  }

  const range = $derived(Array.isArray(value) ? (value as unknown[]) : [undefined, undefined]);
  function setRange(index: 0 | 1, raw: string) {
    const next = [range[0], range[1]];
    if (config.type === 'number-range') {
      next[index] = raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
    } else {
      next[index] = raw || undefined;
    }
    set(next.some((v) => v !== undefined) ? next : undefined);
  }
  const rangeText = $derived.by(() => {
    const [a, b] = range;
    if (a === undefined && b === undefined) return null;
    if (a !== undefined && b !== undefined) return `${a}–${b}`;
    return a !== undefined
      ? m.ui_datatable_range_from({ value: String(a) })
      : m.ui_datatable_range_to({ value: String(b) });
  });
</script>

{#if config.type === 'text'}
  <Field.Root class="w-full sm:w-48">
    <Field.Label class="sr-only">{label}</Field.Label>
    <Input
      bind:value={text}
      oninput={onText}
      placeholder={config.placeholder ?? label}
      autocomplete="off"
    />
  </Field.Root>
{:else if config.type === 'select'}
  <Field.Root class="w-full sm:w-48">
    <Field.Label class="sr-only">{label}</Field.Label>
    <Select
      options={[
        {
          value: '__all',
          label: config.allLabel ?? m.ui_datatable_filter_all({ label: label.toLowerCase() }),
        },
        ...config.options,
      ]}
      value={typeof value === 'string' ? value : '__all'}
      onValueChange={(v) => set(v === '__all' ? undefined : v)}
    />
  </Field.Root>
{:else if config.type === 'boolean'}
  <Field.Root class="w-full sm:w-40">
    <Field.Label class="sr-only">{label}</Field.Label>
    <Select
      options={[
        {
          value: 'any',
          label: config.anyLabel ?? m.ui_datatable_filter_any({ label: label.toLowerCase() }),
        },
        { value: 'true', label: config.trueLabel ?? m.ui_datatable_yes() },
        { value: 'false', label: config.falseLabel ?? m.ui_datatable_no() },
      ]}
      value={typeof value === 'boolean' ? String(value) : 'any'}
      onValueChange={(v) => set(v === 'any' ? undefined : v === 'true')}
    />
  </Field.Root>
{:else}
  <Popover.Root>
    <Popover.Trigger>
      {#snippet child({ props })}
        <Button {...props} variant="outline" class="justify-between gap-2">
          <Icon name="filter" size={16} />
          {label}
          {#if config.type === 'multi-select' && multi.length}
            <span class="rounded-full bg-muted px-1.5 text-xs tabular-nums">{multi.length}</span>
          {:else if config.type !== 'multi-select' && rangeText}
            <span class="text-xs text-muted-foreground tabular-nums">{rangeText}</span>
          {/if}
        </Button>
      {/snippet}
    </Popover.Trigger>
    <Popover.Content aria-label={m.ui_datatable_filter_by({ label })}>
      {#if config.type === 'multi-select'}
        <fieldset class="flex flex-col gap-1">
          <legend class="mb-2 text-sm font-medium">{label}</legend>
          {#each config.options as option (option.value)}
            <Field.Root orientation="horizontal" class="min-h-9 items-center">
              <Checkbox
                checked={multi.includes(option.value)}
                onCheckedChange={(on) => toggleMulti(option.value, on)}
              />
              <Field.Label class="font-normal">{option.label}</Field.Label>
            </Field.Root>
          {/each}
        </fieldset>
      {:else}
        <fieldset class="flex flex-col gap-3">
          <legend class="mb-1 text-sm font-medium">{label}</legend>
          <div class="grid grid-cols-2 gap-3">
            <Field.Root>
              <Field.Label
                >{config.type === 'date-range'
                  ? m.ui_datatable_from()
                  : m.ui_datatable_min()}</Field.Label
              >
              <Input
                type={config.type === 'date-range' ? 'date' : 'text'}
                inputmode={config.type === 'number-range' ? 'decimal' : undefined}
                value={range[0] === undefined ? '' : String(range[0])}
                onchange={(e) => setRange(0, (e.currentTarget as HTMLInputElement).value)}
              />
            </Field.Root>
            <Field.Root>
              <Field.Label
                >{config.type === 'date-range'
                  ? m.ui_datatable_to()
                  : m.ui_datatable_max()}</Field.Label
              >
              <Input
                type={config.type === 'date-range' ? 'date' : 'text'}
                inputmode={config.type === 'number-range' ? 'decimal' : undefined}
                value={range[1] === undefined ? '' : String(range[1])}
                onchange={(e) => setRange(1, (e.currentTarget as HTMLInputElement).value)}
              />
            </Field.Root>
          </div>
        </fieldset>
      {/if}
      {#if value !== undefined}
        <Button variant="ghost" size="sm" class="mt-3 -ml-2" onclick={() => set(undefined)}
          >{m.common_clear()}</Button
        >
      {/if}
    </Popover.Content>
  </Popover.Root>
{/if}
