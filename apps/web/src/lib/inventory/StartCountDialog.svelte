<script lang="ts">
  import {
    ApiError,
    fetchInventoryList,
    formatQuantity,
    inventoryKeys,
    startCount,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    STOCK_COUNT_TYPE_LABELS,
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
  import { CATEGORY_OPTIONS } from './format';

  /**
   * Start a count (inventory-brief §5.4, MANAGER+): type, scope and blind.
   * Full is every stock item; cycle is some categories and/or items not
   * counted in N days; spot is items you tick. Blind is on by default (D13):
   * STAFF then count without seeing what the records say. One attempt key per
   * open, so a double tap never starts two counts.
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

  const typeOptions = STOCK_COUNT_TYPES.map((t) => ({
    value: t,
    label: STOCK_COUNT_TYPE_LABELS[t].label,
    description: STOCK_COUNT_TYPE_LABELS[t].help,
  }));

  const days = $derived(Number(staleDays));
  const scopeError = $derived.by(() => {
    if (!touched) return null;
    if (type === 'cycle') {
      if (staleOn && !(Number.isInteger(days) && days >= 1 && days <= 365))
        return 'Enter 1 to 365 days.';
      if (!categories.length && !staleOn)
        return 'Pick a category, or count items not counted lately.';
    }
    if (type === 'spot' && !itemIds.length) return 'Tick the items to count.';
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
          ? 'No stock items match that. Pick other categories or items.'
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
        <Dialog.Title>Start a count</Dialog.Title>
        <Dialog.Description>
          The items are fixed when you start. Counting can carry on during service: each line is
          compared with what the records said at the moment it was counted.
        </Dialog.Description>
      </Dialog.Header>

      <Field.Root>
        <Field.Label>What to count</Field.Label>
        <RadioGroup bind:value={type} options={typeOptions} variant="card" />
      </Field.Root>

      {#if type === 'cycle'}
        <fieldset class="flex flex-col gap-3">
          <legend class="mb-2 text-sm font-medium text-foreground">Categories</legend>
          <div class="grid grid-cols-2 gap-x-4 gap-y-1">
            {#each CATEGORY_OPTIONS as c (c.value)}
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
              <Field.Label class="font-medium">Also items not counted lately</Field.Label>
              <Field.Description
                >Anything not counted in this many days, or never.</Field.Description
              >
            </div>
            <Switch bind:checked={staleOn} />
          </Field.Root>
          {#if staleOn}
            <Field.Root class="max-w-40">
              <Field.Label>Days</Field.Label>
              <Input bind:value={staleDays} inputmode="numeric" class="tabular-nums" />
            </Field.Root>
          {/if}
        </fieldset>
      {:else if type === 'spot'}
        <div class="flex flex-col gap-2">
          <Field.Root>
            <Field.Label>Items</Field.Label>
            <Input type="search" bind:value={search} placeholder="Search stock" />
            <Field.Description>{itemIds.length} picked</Field.Description>
          </Field.Root>
          <ul class="max-h-56 divide-y overflow-y-auto border-y" aria-label="Stock items">
            {#if items.isPending}
              {#each [0, 1, 2, 3] as i (i)}
                <li class="flex items-center gap-3 py-3">
                  <Skeleton class="size-5" /><Skeleton class="h-4 w-40" />
                </li>
              {/each}
            {:else if items.isError}
              <li class="py-3">
                <Alert tone="destructive" title="Couldn’t load stock items">
                  {#snippet actions()}<Button
                      variant="outline"
                      size="sm"
                      onclick={() => items.refetch()}>Retry</Button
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
                <li class="py-3 text-sm text-muted-foreground">No stock items match.</li>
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
          <Field.Label class="font-medium">Blind count</Field.Label>
          <Field.Description>
            Staff counting don’t see what the records expect, so they count what’s there.
          </Field.Description>
        </div>
        <Switch bind:checked={blind} />
      </Field.Root>

      <Field.Root>
        <Field.Label>Note (optional)</Field.Label>
        <Textarea bind:value={notes} rows={2} maxlength={500} />
      </Field.Root>

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}>Cancel</Button>
        <Button type="submit" size="touch" loading={busy}>Start count</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
