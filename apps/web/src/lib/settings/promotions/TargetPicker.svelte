<script lang="ts">
  import { tick } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Combobox, Field, IconButton, Skeleton } from '@ocopus/ui';
  import type { PickOption } from './targets';

  /**
   * RX-22: picks what a scheme applies to, one at a time from a Combobox
   * (type to filter; big catalogs search on the server through `onSearch`),
   * listed below with a remove button each. Used for categories and for
   * items, styles and variants, in Settings › Promotions and HQ ›
   * Promotions. `known` names picks that aren't in `options` (the scheme's
   * `targetLabels`); a pick nobody can name is "No longer in the catalog".
   * Removing a pick moves focus to the next one (or back to the field).
   */
  interface Props {
    picks: string[];
    options: readonly PickOption[];
    known?: readonly PickOption[];
    /** The field's label ("Add a category"). */
    label: string;
    /** The chosen list's name ("Chosen categories"). */
    listLabel: string;
    placeholder: string;
    status?: 'loading' | 'error' | 'ready';
    error?: string | null;
    /** Shown in the open list when the catalog has nothing to pick at all. */
    emptyText?: string;
    onSearch?: (query: string) => void;
    /** The list closed (a search can be dropped). */
    onClose?: () => void;
    /** Retry loading the catalog after a failure. */
    onRetry?: () => void;
    /** At most this many picks (the API takes 200 of each kind). */
    max?: number;
  }

  let {
    picks = $bindable(),
    options,
    known = [],
    label,
    listLabel,
    placeholder,
    status = 'ready',
    error = null,
    emptyText,
    onSearch,
    onClose,
    onRetry,
    max = 200,
  }: Props = $props();

  const byKey = $derived(new Map([...known, ...options].map((o) => [o.key, o])));
  const choices = $derived(
    options
      .filter((o) => !picks.includes(o.key))
      .map((o) => ({ value: o.key, label: o.label, ...(o.hint && { hint: o.hint }) })),
  );
  const nothingText = $derived(
    status === 'loading'
      ? m.settings_promo_pick_loading()
      : options.length === 0 && emptyText
        ? emptyText
        : m.settings_promo_pick_none(),
  );
  let pick = $state('');
  let root = $state<HTMLDivElement | null>(null);

  function add(key: string) {
    if (!key || picks.includes(key) || picks.length >= max) return;
    picks = [...picks, key];
    pick = '';
    // The field is re-created empty; keep the keyboard on it.
    void tick().then(() => root?.querySelector<HTMLInputElement>('input')?.focus());
  }
  function remove(key: string) {
    const at = picks.indexOf(key);
    picks = picks.filter((k) => k !== key);
    // WCAG 2.4.3: the button that had focus is gone; go to the next one.
    void tick().then(() => {
      const buttons = root?.querySelectorAll<HTMLButtonElement>('[data-target-pick] button');
      const next = buttons?.length ? buttons[Math.min(at, buttons.length - 1)] : null;
      (next ?? root?.querySelector<HTMLInputElement>('input'))?.focus();
    });
  }
</script>

<div bind:this={root} class="flex flex-col gap-3" data-target-picker>
  {#if status === 'error'}
    <Alert tone="destructive">
      {m.settings_promo_pick_failed()}
      {#snippet actions()}
        {#if onRetry}<Button size="sm" variant="outline" onclick={onRetry}
            >{m.common_retry()}</Button
          >{/if}
      {/snippet}
    </Alert>
  {:else}
    <Field.Root invalid={!!error} disabled={picks.length >= max}>
      <Field.Label>{label}</Field.Label>
      {#key picks.length}
        <Combobox
          options={choices}
          bind:value={pick}
          {placeholder}
          emptyText={nothingText}
          {onSearch}
          {onClose}
          onValueChange={(v) => add(v)}
        />
      {/key}
      {#if picks.length >= max}
        <Field.Description>{m.settings_promo_pick_max({ count: String(max) })}</Field.Description>
      {/if}
      <Field.Error message={error} />
    </Field.Root>
  {/if}

  {#if status === 'loading' && picks.length > 0 && options.length === 0 && known.length === 0}
    <div class="flex flex-col divide-y border-y" aria-busy="true">
      {#each picks as k (k)}
        <div class="flex min-h-12 items-center py-2"><Skeleton class="h-4 w-48" /></div>
      {/each}
    </div>
  {:else if picks.length > 0}
    <ul class="flex flex-col divide-y border-y" aria-label={listLabel}>
      {#each picks as k (k)}
        {@const o = byKey.get(k)}
        {@const name = o?.label ?? m.settings_promo_pick_missing()}
        <li class="flex min-h-12 items-center gap-3 py-1.5" data-target-pick>
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-sm font-medium text-foreground" title={name}>{name}</span>
            {#if o?.hint}<span class="truncate text-xs text-muted-foreground">{o.hint}</span>{/if}
          </div>
          <IconButton
            icon="close"
            variant="ghost"
            label={m.settings_promo_pick_remove({ name })}
            onclick={() => remove(k)}
          />
        </li>
      {/each}
    </ul>
  {/if}
</div>
