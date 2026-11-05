<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import {
    toPresentedError,
    ApiError,
    type SchemeInput,
    type SchemeView,
  } from '@ocopus/client-core';
  import {
    PROMOTION_KINDS,
    promotionRuleProblem,
    type PromotionKind,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Checkbox,
    Field,
    IconButton,
    Input,
    MoneyInput,
    SegmentedControl,
    Select,
    Sheet,
    Switch,
    TimeInput,
  } from '@ocopus/ui';
  import { businessVertical } from '$lib/i18n/vertical';
  import { useMedia } from '$lib/tables/media.svelte';
  import { weekdayLabels } from './summary';
  import TargetPicker from './TargetPicker.svelte';
  import {
    categoryOptions,
    labelOptions,
    picksOf,
    targetOf,
    type PickOption,
    type TargetScope,
  } from './targets';

  /**
   * RX-21/22: add or edit a scheme, at an outlet (Settings > Promotions) or
   * for the brand (HQ > Promotions). The kind decides the figures asked for;
   * the domain's `promotionRuleProblem` checks them before sending (the
   * server answers the same, 400 `PROMOTION_INVALID` with the field). It
   * applies to everything, to chosen categories, or to chosen items, styles
   * and variants (RX-22 pickers). The window is local time in the business's
   * zone (each outlet's own for a brand scheme). The caller saves
   * (`onSubmit`): an outlet or a brand route.
   */
  interface Props {
    open: boolean;
    promotion: SchemeView | null;
    currency: string;
    categories: readonly { id: string; name: string }[];
    /** The categories query: still loading, failed, or ready. */
    categoriesState?: 'loading' | 'error' | 'ready';
    /** Items, styles and their variants to pick from (`itemOptions`). */
    items: readonly PickOption[];
    itemsState?: 'loading' | 'error' | 'ready';
    /** Server-side item search for catalogs bigger than one page. */
    onItemSearch?: (query: string) => void;
    /** Load the catalog again after its query failed. */
    onRetryCatalog?: () => void;
    onSubmit: (body: SchemeInput, existing: SchemeView | null) => Promise<void>;
    onSaved: () => void | Promise<void>;
    /** HQ: the calm plan notice for 403 `FEATURE_NOT_IN_PLAN` (RX-36). */
    planNotice?: Snippet;
  }

  let {
    open = $bindable(false),
    promotion,
    currency,
    categories,
    categoriesState = 'ready',
    items,
    itemsState = 'ready',
    onItemSearch,
    onRetryCatalog,
    onSubmit,
    onSaved,
    planNotice,
  }: Props = $props();
  // A food business picks dishes; a shop items, styles and sizes.
  const vertical = $derived(businessVertical());
  const wide = useMedia('(min-width: 768px)');

  type TierDraft = { min: string; type: 'percentage' | 'fixed'; value: string };

  let name = $state('');
  let kind = $state<PromotionKind>('percent_off');
  let value = $state('');
  let buyQty = $state('1');
  let getQty = $state('1');
  let getPercent = $state('100');
  let bundleQty = $state('2');
  let bundlePrice = $state('');
  let tiers = $state<TierDraft[]>([]);
  let scope = $state<TargetScope>('all');
  let picked = $state<string[]>([]);
  let startsOn = $state('');
  let endsOn = $state('');
  let days = $state<number[]>([]);
  let fromTime = $state('');
  let toTime = $state('');
  let stackable = $state(false);
  let active = $state(true);
  let tried = $state(false);
  let saving = $state(false);
  let failure = $state<string | null>(null);
  let planRefused = $state(false);
  let serverField = $state<string | null>(null);

  const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

  // Seed the form each time the sheet opens. Only `open` and `promotion` are
  // dependencies (`untrack`): reading the fields it writes (the kind, the
  // tiers) must not re-run it, or choosing a kind would wipe what was typed.
  $effect(() => {
    if (!open) return;
    const p = promotion;
    untrack(() => seed(p));
  });
  function seed(p: SchemeView | null) {
    name = p?.name ?? '';
    kind = p?.kind ?? 'percent_off';
    value = str(p?.value);
    buyQty = str(p?.buyQty) || '1';
    getQty = str(p?.getQty) || '1';
    getPercent = str(p?.getPercent) || '100';
    bundleQty = str(p?.bundleQty) || '2';
    bundlePrice = str(p?.bundlePrice);
    tiers = (p?.tiers ?? []).map((t) => ({
      min: String(t.minSubtotal),
      type: t.type,
      value: String(t.value),
    }));
    if (kind === 'bill_tier' && tiers.length === 0)
      tiers = [{ min: '', type: 'percentage', value: '' }];
    const target = picksOf(p?.target);
    picked = target.picks;
    scope = target.scope;
    startsOn = p?.startsOn ?? '';
    endsOn = p?.endsOn ?? '';
    days = [...(p?.days ?? [])];
    fromTime = p?.fromTime ?? '';
    toTime = p?.toTime ?? '';
    stackable = p?.stackable === true;
    active = p?.active ?? true;
    tried = false;
    failure = null;
    planRefused = false;
    serverField = null;
  }

  const kindOptions = $derived(
    PROMOTION_KINDS.map((k) => ({
      value: k,
      label: {
        percent_off: m.settings_promo_kind_percent(),
        amount_off: m.settings_promo_kind_amount(),
        buy_x_get_y: m.settings_promo_kind_bxgy(),
        n_for_price: m.settings_promo_kind_bundle(),
        bill_tier: m.settings_promo_kind_tier(),
      }[k],
    })),
  );
  const scopeOptions = $derived([
    { value: 'all', label: m.settings_promo_scope_all() },
    { value: 'categories', label: m.settings_promo_scope_categories_short() },
    { value: 'items', label: m.settings_promo_scope_items_short() },
  ]);
  const catOptions = $derived(categoryOptions(categories));
  const known = $derived(labelOptions(promotion?.targetLabels));
  /** The picks of the scope in view (switching scope keeps the other kind's until save). */
  const scopePicks = $derived(
    picked.filter((k) =>
      scope === 'categories' ? k.startsWith('category:') : !k.startsWith('category:'),
    ),
  );
  const tierTypeOptions = $derived([
    { value: 'percentage', label: m.settings_promo_tier_percent() },
    { value: 'fixed', label: m.settings_promo_tier_amount() },
  ]);

  const num = (s: string) => (s.trim() === '' ? undefined : Number(s));

  /** The request body for the current form. */
  const body = $derived.by((): SchemeInput => {
    const base: SchemeInput = {
      name: name.trim(),
      kind,
      target: targetOf(scope, picked),
      stackable,
      active,
      startsOn: startsOn || null,
      endsOn: endsOn || null,
      days: [...days].sort(),
      fromTime: fromTime || null,
      toTime: toTime || null,
    };
    if (kind === 'percent_off' || kind === 'amount_off') return { ...base, value: num(value) };
    if (kind === 'buy_x_get_y') {
      return { ...base, buyQty: num(buyQty), getQty: num(getQty), getPercent: num(getPercent) };
    }
    if (kind === 'n_for_price')
      return { ...base, bundleQty: num(bundleQty), bundlePrice: num(bundlePrice) };
    return {
      ...base,
      tiers: tiers.map((t) => ({
        minSubtotal: Number(t.min) || 0,
        type: t.type,
        value: Number(t.value) || 0,
      })),
    };
  });

  // No day ticked = every day: the body sends [] (the server stores none, and
  // an edit that unticks every day clears them); the shared check reads that
  // as "no days set", not as an empty list it would refuse.
  /** Fields that show their own message under them. */
  const FIELDS_WITH_MESSAGES = new Set([
    'name',
    'value',
    'buyQty',
    'getQty',
    'getPercent',
    'bundleQty',
    'bundlePrice',
    'tiers',
    'days',
    'startsOn',
    'endsOn',
    'fromTime',
    'toTime',
  ]);
  const problem = $derived(
    promotionRuleProblem({
      ...body,
      days: body.days?.length ? body.days : null,
      id: 'draft',
    } as never),
  );
  const scopeError = $derived(tried && scope !== 'all' && scopePicks.length === 0);
  /** The message for a field the domain (or the server) refused, by reason. */
  const fieldError = (field: string) => {
    if (!tried) return null;
    if (problem?.field === field) {
      switch (problem.reason) {
        case 'percent_range':
          return m.settings_promo_err_percent();
        case 'whole_number':
        case 'at_least_two':
          return m.settings_promo_err_whole();
        case 'before_start':
          return m.settings_promo_err_before_start();
        case 'positive':
          return m.settings_promo_err_positive();
        default:
          return m.settings_promo_err_field();
      }
    }
    return serverField === field ? m.settings_promo_err_field() : null;
  };

  function toggleDay(d: number, on: boolean) {
    days = on ? [...new Set([...days, d])] : days.filter((x) => x !== d);
    failure = null;
  }
  const daysError = $derived(
    tried && problem?.field === 'days' ? m.settings_promo_err_days() : null,
  );
  /** The picker edits the scope's picks; the other kind's stay as they were. */
  function setScopePicks(next: string[]) {
    picked = [...picked.filter((k) => !scopePicks.includes(k)), ...next];
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    tried = true;
    serverField = null;
    if (problem && !FIELDS_WITH_MESSAGES.has(problem.field)) {
      // A problem no field shows (days, target): never fail silently.
      failure = m.settings_promo_err_form();
      return;
    }
    if (problem || scopeError) return;
    saving = true;
    failure = null;
    planRefused = false;
    try {
      await onSubmit(body, promotion);
      open = false;
      await onSaved();
    } catch (error) {
      planRefused =
        !!planNotice &&
        error instanceof ApiError &&
        error.status === 403 &&
        error.code === 'FEATURE_NOT_IN_PLAN';
      failure = planRefused ? null : toPresentedError(error).message;
      if (error instanceof ApiError && error.code === 'PROMOTION_INVALID') {
        const details = error.details as { field?: unknown } | undefined;
        serverField = typeof details?.field === 'string' ? details.field : null;
      }
    } finally {
      saving = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content
    side={wide.matches ? 'right' : 'bottom'}
    class="flex flex-col gap-0 p-0 md:w-[min(32rem,100%-3rem)]"
  >
    <form class="flex min-h-0 flex-1 flex-col" novalidate onsubmit={save}>
      <Sheet.Header class="border-b px-6 pt-6 pr-14 pb-4">
        <Sheet.Title
          >{promotion
            ? m.settings_promo_edit_title({ name: promotion.name })
            : m.settings_promo_add_title()}</Sheet.Title
        >
        <Sheet.Description>{m.settings_promo_sheet_desc()}</Sheet.Description>
      </Sheet.Header>

      <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        {#if planRefused && planNotice}{@render planNotice()}{/if}
        {#if failure}<Alert tone="destructive" role="alert">{failure}</Alert>{/if}
        <Field.Root invalid={!!fieldError('name')} required>
          <Field.Label>{m.common_name()}</Field.Label>
          <Input bind:value={name} maxlength={80} placeholder={m.settings_promo_name_ph()} />
          <Field.Error message={fieldError('name')} />
        </Field.Root>

        <Field.Root>
          <Field.Label>{m.settings_promo_kind()}</Field.Label>
          <Select
            options={kindOptions}
            bind:value={kind}
            onValueChange={(v) => {
              if (v === 'bill_tier' && tiers.length === 0)
                tiers = [{ min: '', type: 'percentage', value: '' }];
            }}
          />
        </Field.Root>

        {#if kind === 'percent_off'}
          <Field.Root invalid={!!fieldError('value')} required>
            <Field.Label>{m.settings_promo_percent_off()}</Field.Label>
            <Input bind:value inputmode="decimal" placeholder="20" />
            <Field.Error message={fieldError('value')} />
          </Field.Root>
        {:else if kind === 'amount_off'}
          <Field.Root invalid={!!fieldError('value')} required>
            <Field.Label>{m.settings_promo_amount_off()}</Field.Label>
            <MoneyInput bind:value {currency} />
            <Field.Description>{m.settings_promo_amount_off_hint()}</Field.Description>
            <Field.Error message={fieldError('value')} />
          </Field.Root>
        {:else if kind === 'buy_x_get_y'}
          <div class="grid grid-cols-2 gap-4">
            <Field.Root invalid={!!fieldError('buyQty')} required>
              <Field.Label>{m.settings_promo_buy()}</Field.Label>
              <Input bind:value={buyQty} inputmode="numeric" />
              <Field.Error message={fieldError('buyQty')} />
            </Field.Root>
            <Field.Root invalid={!!fieldError('getQty')} required>
              <Field.Label>{m.settings_promo_get()}</Field.Label>
              <Input bind:value={getQty} inputmode="numeric" />
              <Field.Error message={fieldError('getQty')} />
            </Field.Root>
          </div>
          <Field.Root invalid={!!fieldError('getPercent')}>
            <Field.Label>{m.settings_promo_get_percent()}</Field.Label>
            <Input bind:value={getPercent} inputmode="decimal" />
            <Field.Description>{m.settings_promo_get_percent_hint()}</Field.Description>
            <Field.Error message={fieldError('getPercent')} />
          </Field.Root>
        {:else if kind === 'n_for_price'}
          <div class="grid grid-cols-2 gap-4">
            <Field.Root invalid={!!fieldError('bundleQty')} required>
              <Field.Label>{m.settings_promo_bundle_qty()}</Field.Label>
              <Input bind:value={bundleQty} inputmode="numeric" />
              <Field.Error message={fieldError('bundleQty')} />
            </Field.Root>
            <Field.Root invalid={!!fieldError('bundlePrice')} required>
              <Field.Label>{m.settings_promo_bundle_price()}</Field.Label>
              <MoneyInput bind:value={bundlePrice} {currency} />
              <Field.Error message={fieldError('bundlePrice')} />
            </Field.Root>
          </div>
        {:else}
          <fieldset class="flex flex-col gap-3">
            <legend class="pb-1 text-sm font-medium text-foreground"
              >{m.settings_promo_tiers()}</legend
            >
            <ul
              class="flex flex-col divide-y border-y"
              aria-describedby={fieldError('tiers') ? 'promo-tiers-error' : undefined}
            >
              {#each tiers as tier, i (i)}
                <li class="py-3">
                  <fieldset class="flex flex-col gap-3">
                    <legend class="sr-only">{m.settings_promo_tier_n({ n: String(i + 1) })}</legend>
                    <div class="flex items-center justify-between gap-3" aria-hidden="true">
                      <span class="text-sm font-medium text-foreground"
                        >{m.settings_promo_tier_n({ n: String(i + 1) })}</span
                      >
                    </div>
                    <div class="grid gap-3 sm:grid-cols-2">
                      <Field.Root>
                        <Field.Label>{m.settings_promo_tier_from()}</Field.Label>
                        <MoneyInput bind:value={tier.min} {currency} />
                      </Field.Root>
                      <Field.Root>
                        <Field.Label>{m.settings_promo_tier_off()}</Field.Label>
                        {#if tier.type === 'fixed'}
                          <MoneyInput bind:value={tier.value} {currency} />
                        {:else}
                          <Input bind:value={tier.value} inputmode="decimal" />
                        {/if}
                      </Field.Root>
                    </div>
                    <div class="flex flex-wrap items-end justify-between gap-3">
                      <Field.Root>
                        <Field.Label>{m.settings_promo_tier_type()}</Field.Label>
                        <SegmentedControl
                          options={tierTypeOptions}
                          value={tier.type}
                          onValueChange={(v) =>
                            (tier.type = v === 'fixed' ? 'fixed' : 'percentage')}
                        />
                      </Field.Root>
                      <IconButton
                        icon="trash"
                        size="sm"
                        label={m.settings_promo_tier_remove_n({ n: String(i + 1) })}
                        disabled={tiers.length === 1}
                        onclick={() => (tiers = tiers.filter((_, j) => j !== i))}
                      />
                    </div>
                  </fieldset>
                </li>
              {/each}
            </ul>
            {#if fieldError('tiers')}
              <p id="promo-tiers-error" class="text-sm font-medium text-destructive" role="alert">
                {m.settings_promo_err_tiers()}
              </p>
            {/if}
            {#if tiers.length < 10}
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onclick={() => (tiers = [...tiers, { min: '', type: 'percentage', value: '' }])}
                  >{m.settings_promo_tier_add()}</Button
                >
              </div>
            {/if}
          </fieldset>
        {/if}

        <Field.Root>
          <Field.Label>{m.settings_promo_applies_to()}</Field.Label>
          <SegmentedControl
            options={scopeOptions}
            value={scope}
            onValueChange={(v) => (scope = v === 'categories' || v === 'items' ? v : 'all')}
          />
          {#if kind === 'bill_tier'}
            <Field.Description>{m.settings_promo_tier_scope_hint()}</Field.Description>
          {/if}
        </Field.Root>
        {#if scope === 'categories'}
          <TargetPicker
            bind:picks={() => scopePicks, setScopePicks}
            options={catOptions}
            {known}
            label={m.settings_promo_pick_categories()}
            placeholder={m.settings_promo_pick_categories_ph()}
            status={categoriesState}
            listLabel={m.settings_promo_picked_categories()}
            emptyText={m.settings_promo_no_categories()}
            onRetry={onRetryCatalog}
            error={scopeError ? m.settings_promo_err_categories() : null}
          />
        {:else if scope === 'items'}
          <TargetPicker
            bind:picks={() => scopePicks, setScopePicks}
            options={items}
            {known}
            label={m.settings_promo_pick_items({ vertical })}
            placeholder={m.settings_promo_pick_items_ph({ vertical })}
            status={itemsState}
            onSearch={onItemSearch}
            onClose={() => onItemSearch?.('')}
            listLabel={m.settings_promo_picked_items({ vertical })}
            emptyText={m.settings_promo_no_items()}
            onRetry={onRetryCatalog}
            error={scopeError ? m.settings_promo_err_items({ vertical }) : null}
          />
        {/if}

        <div class="grid gap-4 sm:grid-cols-2">
          <Field.Root invalid={!!fieldError('startsOn')}>
            <Field.Label>{m.settings_promo_starts()}</Field.Label>
            <Input type="date" bind:value={startsOn} />
            <Field.Error message={fieldError('startsOn')} />
          </Field.Root>
          <Field.Root invalid={!!fieldError('endsOn')}>
            <Field.Label>{m.settings_promo_ends()}</Field.Label>
            <Input type="date" bind:value={endsOn} min={startsOn || undefined} />
            <Field.Error message={fieldError('endsOn')} />
          </Field.Root>
        </div>

        <fieldset
          class="flex flex-col gap-2"
          aria-describedby={daysError ? 'promo-days-hint promo-days-error' : 'promo-days-hint'}
        >
          <legend class="pb-1 text-sm font-medium text-foreground">{m.settings_promo_days()}</legend
          >
          <div class="flex flex-wrap gap-x-4 gap-y-2">
            {#each weekdayLabels() as label, d (d)}
              <Field.Root orientation="horizontal" class="items-center gap-2">
                <Checkbox
                  checked={days.includes(d)}
                  onCheckedChange={(v) => toggleDay(d, v === true)}
                />
                <Field.Label class="text-sm text-foreground">{label}</Field.Label>
              </Field.Root>
            {/each}
          </div>
          <p id="promo-days-hint" class="text-sm text-muted-foreground">
            {m.settings_promo_days_hint()}
          </p>
          {#if daysError}
            <p id="promo-days-error" class="text-sm font-medium text-destructive">{daysError}</p>
          {/if}
        </fieldset>

        <div class="grid gap-4 sm:grid-cols-2">
          <Field.Root invalid={!!fieldError('fromTime')}>
            <Field.Label>{m.settings_promo_from_time()}</Field.Label>
            <TimeInput bind:value={fromTime} />
            <Field.Error message={fieldError('fromTime')} />
          </Field.Root>
          <Field.Root invalid={!!fieldError('toTime')}>
            <Field.Label>{m.settings_promo_to_time()}</Field.Label>
            <TimeInput bind:value={toTime} />
            <Field.Error message={fieldError('toTime')} />
          </Field.Root>
        </div>

        <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-4">
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <Field.Label>{m.settings_promo_stackable()}</Field.Label>
            <Field.Description>{m.settings_promo_stackable_hint()}</Field.Description>
          </div>
          <Switch bind:checked={stackable} class="mt-0.5" />
        </Field.Root>
        <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-4">
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <Field.Label>{m.settings_promo_active()}</Field.Label>
            <Field.Description>{m.settings_promo_active_hint()}</Field.Description>
          </div>
          <Switch bind:checked={active} class="mt-0.5" />
        </Field.Root>
      </div>

      <Sheet.Footer class="flex-row justify-end gap-2 border-t px-6 py-4">
        <Button variant="ghost" onclick={() => (open = false)} disabled={saving}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" loading={saving}
          >{promotion ? m.settings_promo_save() : m.settings_promo_add()}</Button
        >
      </Sheet.Footer>
    </form>
  </Sheet.Content>
</Sheet.Root>
