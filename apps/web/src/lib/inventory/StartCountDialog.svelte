<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    ApiError,
    fetchInventoryList,
    fetchPoCatalogItems,
    formatQuantity,
    inventoryKeys,
    startCount,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    MAX_COUNT_STYLES,
    STOCK_COUNT_TYPES,
    type InventoryCategory,
    type StockCountType,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    Field,
    Input,
    RadioGroup,
    Skeleton,
    Switch,
    Textarea,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import { categoryOptions } from './format';
  import { countTypeHelp, countTypeLabel } from './labels';

  /**
   * Start a count (inventory-brief §5.4, MANAGER+): type, scope and blind.
   * Full is every stock item; cycle is some categories and/or items not
   * counted in N days; spot is items you tick. Blind is on by default (D13):
   * STAFF then count without seeing what the records say. One attempt key per
   * open, so a double tap never starts two counts.
   *
   * RX-12: a cycle count may also take catalog styles (products with
   * variants): every variant's stock item is counted, so a shop can count
   * one rack of kurtas in every size and colour.
   */
  interface Props {
    open: boolean;
    businessId: string;
    tenant: string;
    client: PolicyClient;
    blindDefault: boolean;
  }
  let { open = $bindable(false), businessId, tenant, client, blindDefault }: Props = $props();
  const queryClient = useQueryClient();

  let type = $state<StockCountType>('full');
  let categories = $state<InventoryCategory[]>([]);
  let staleOn = $state(false);
  let staleDays = $state('7');
  let itemIds = $state<string[]>([]);
  let search = $state('');
  let styleIds = $state<string[]>([]);
  let styleSearch = $state('');
  let blind = $state(true);
  let notes = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);
  let attemptKey = $state('');

  $effect(() => {
    if (open) {
      type = 'full';
      categories = [];
      staleOn = false;
      staleDays = '7';
      itemIds = [];
      search = '';
      styleIds = [];
      styleSearch = '';
      blind = blindDefault;
      notes = '';
      error = null;
      touched = false;
      attemptKey = crypto.randomUUID();
    }
  });

  const items = createQuery(() => ({
    queryKey: inventoryKeys.list(businessId, { q: search.trim() || undefined, limit: 50 }),
    queryFn: () =>
      fetchInventoryList(client, businessId, { q: search.trim() || undefined, limit: 50 }),
    enabled: open && type === 'spot',
  }));
  const pickable = $derived((items.data?.items ?? []).filter((i) => i.trackStock));

  const styles = createQuery(() => ({
    queryKey: ['biz', businessId, 'inventory', 'count-styles', styleSearch.trim()] as const,
    queryFn: () => fetchPoCatalogItems(client, businessId, styleSearch.trim() || undefined),
    enabled: open && type === 'cycle',
  }));
  const pickableStyles = $derived((styles.data ?? []).filter((s) => s.variantCount > 0));

  const typeOptions = $derived(
    STOCK_COUNT_TYPES.map((t) => ({
      value: t,
      label: countTypeLabel(t),
      description: countTypeHelp(t),
    })),
  );

  const days = $derived(Number(staleDays));
  const scopeError = $derived.by(() => {
    if (!touched) return null;
    if (type === 'cycle') {
      if (staleOn && !(Number.isInteger(days) && days >= 1 && days <= 365))
        return m.inv_start_err_days();
      if (!categories.length && !staleOn && !styleIds.length) return m.inv_start_err_scope();
      if (styleIds.length > MAX_COUNT_STYLES)
        return m.inv_start_err_styles({ max: MAX_COUNT_STYLES });
    }
    if (type === 'spot' && !itemIds.length) return m.inv_start_err_tick();
    return null;
  });

  function toggle<T extends string>(list: T[], value: T, on: boolean): T[] {
    return on ? [...new Set([...list, value])] : list.filter((v) => v !== value);
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (scopeError || busy) return;
    busy = true;
    error = null;
    try {
      const count = await startCount(client, businessId, {
        type,
        scope:
          type === 'cycle'
            ? {
                ...(categories.length ? { categories } : {}),
                ...(staleOn ? { notCountedDays: days } : {}),
                ...(styleIds.length ? { styleIds } : {}),
              }
            : type === 'spot'
              ? { itemIds }
              : {},
        blind,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        idempotencyKey: attemptKey,
      });
      void queryClient.invalidateQueries({ queryKey: ['biz', businessId, 'inventory', 'counts'] });
      open = false;
      await goto(`${tenant}/inventory/counts/${count.id}`);
    } catch (e) {
      error =
        e instanceof ApiError && e.code === 'COUNT_SCOPE_EMPTY'
          ? m.inv_start_err_empty()
          : toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>{m.inv_start_title()}</Dialog.Title>
        <Dialog.Description>{m.inv_start_lead({ vertical: businessVertical() })}</Dialog.Description
        >
      </Dialog.Header>

      <Field.Root>
        <Field.Label>{m.inv_start_what()}</Field.Label>
        <RadioGroup bind:value={type} options={typeOptions} variant="card" />
      </Field.Root>

      {#if type === 'cycle'}
        <fieldset class="flex flex-col gap-3">
          <legend class="mb-2 text-sm font-medium text-foreground">{m.inv_categories()}</legend>
          <div class="grid grid-cols-2 gap-x-4 gap-y-1">
            {#each categoryOptions(businessVertical(), categories) as c (c.value)}
              <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
                <Checkbox
                  checked={categories.includes(c.value)}
                  onCheckedChange={(v) =>
                    (categories = toggle(categories, c.value as InventoryCategory, v === true))}
                />
                <Field.Label class="font-normal">{c.label}</Field.Label>
              </Field.Root>
            {/each}
          </div>
          <Field.Root
            orientation="horizontal"
            class="flex-nowrap items-center justify-between gap-4 border-t pt-3"
          >
            <div class="flex min-w-0 flex-col gap-0.5">
              <Field.Label class="font-medium">{m.inv_start_stale()}</Field.Label>
              <Field.Description>{m.inv_start_stale_help()}</Field.Description>
            </div>
            <Switch bind:checked={staleOn} />
          </Field.Root>
          {#if staleOn}
            <Field.Root class="max-w-40">
              <Field.Label>{m.inv_days()}</Field.Label>
              <Input bind:value={staleDays} inputmode="numeric" class="tabular-nums" />
            </Field.Root>
          {/if}
          <div class="flex flex-col gap-2 border-t pt-3">
            <Field.Root>
              <Field.Label>{m.inv_start_styles()}</Field.Label>
              <Input
                type="search"
                bind:value={styleSearch}
                placeholder={m.inv_start_styles_search()}
              />
              <Field.Description
                >{m.inv_start_styles_help({ count: styleIds.length })}</Field.Description
              >
            </Field.Root>
            <ul
              class="max-h-48 divide-y overflow-y-auto border-y"
              aria-label={m.inv_start_styles()}
            >
              {#if styles.isPending}
                {#each [0, 1, 2] as i (i)}
                  <li class="flex items-center gap-3 py-3">
                    <Skeleton class="size-5" /><Skeleton class="h-4 w-40" />
                  </li>
                {/each}
              {:else if styles.isError}
                <li class="py-3">
                  <Alert tone="destructive" title={m.inv_start_styles_error()}>
                    {#snippet actions()}<Button
                        variant="outline"
                        size="sm"
                        onclick={() => styles.refetch()}>{m.common_retry()}</Button
                      >{/snippet}
                  </Alert>
                </li>
              {:else}
                {#each pickableStyles as st (st.id)}
                  <li>
                    <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3 py-1">
                      <Checkbox
                        checked={styleIds.includes(st.id)}
                        onCheckedChange={(v) => (styleIds = toggle(styleIds, st.id, v === true))}
                      />
                      <Field.Label class="flex-1 font-normal">
                        {st.name}
                        <span class="text-muted-foreground tabular-nums">
                          · {m.inv_start_style_variants({ count: st.variantCount })}</span
                        >
                      </Field.Label>
                    </Field.Root>
                  </li>
                {:else}
                  <li class="py-3 text-sm text-muted-foreground">{m.inv_start_styles_none()}</li>
                {/each}
              {/if}
            </ul>
          </div>
        </fieldset>
      {:else if type === 'spot'}
        <div class="flex flex-col gap-2">
          <Field.Root>
            <Field.Label>{m.inv_items()}</Field.Label>
            <Input type="search" bind:value={search} placeholder={m.inv_search_stock()} />
            <Field.Description>{m.inv_picked_count({ count: itemIds.length })}</Field.Description>
          </Field.Root>
          <ul class="max-h-56 divide-y overflow-y-auto border-y" aria-label={m.inv_stock_items()}>
            {#if items.isPending}
              {#each [0, 1, 2, 3] as i (i)}
                <li class="flex items-center gap-3 py-3">
                  <Skeleton class="size-5" /><Skeleton class="h-4 w-40" />
                </li>
              {/each}
            {:else if items.isError}
              <li class="py-3">
                <Alert tone="destructive" title={m.inv_stock_items_error()}>
                  {#snippet actions()}<Button
                      variant="outline"
                      size="sm"
                      onclick={() => items.refetch()}>{m.common_retry()}</Button
                    >{/snippet}
                </Alert>
              </li>
            {:else}
              {#each pickable as it (it.id)}
                <li>
                  <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3 py-1">
                    <Checkbox
                      checked={itemIds.includes(it.id)}
                      onCheckedChange={(v) => (itemIds = toggle(itemIds, it.id, v === true))}
                    />
                    <Field.Label class="flex-1 font-normal">
                      {it.name}
                      <span class="text-muted-foreground tabular-nums">
                        · {formatQuantity(it.stockBase, it.baseUnit, it.displayUnit)}</span
                      >
                    </Field.Label>
                  </Field.Root>
                </li>
              {:else}
                <li class="py-3 text-sm text-muted-foreground">
                  {m.inv_no_stock_items_match_period()}
                </li>
              {/each}
            {/if}
          </ul>
        </div>
      {/if}
      {#if scopeError}<p class="text-sm text-destructive" role="alert">{scopeError}</p>{/if}

      <Field.Root
        orientation="horizontal"
        class="flex-nowrap items-start justify-between gap-4 border-t pt-4"
      >
        <div class="flex min-w-0 flex-col gap-0.5">
          <Field.Label class="font-medium">{m.inv_blind_count()}</Field.Label>
          <Field.Description>{m.inv_blind_count_help()}</Field.Description>
        </div>
        <Switch bind:checked={blind} />
      </Field.Root>

      <Field.Root>
        <Field.Label>{m.inv_note_optional()}</Field.Label>
        <Textarea bind:value={notes} rows={2} maxlength={500} />
      </Field.Root>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" size="touch" loading={busy}>{m.inv_start_count()}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
