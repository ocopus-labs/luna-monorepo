<script lang="ts">
  import {
    createEstimate,
    dateKey,
    fetchCatalogItems,
    fetchCustomers,
    priceEstimate,
    toPresentedError,
    updateEstimate,
    type Estimate,
    type EstimatePrice,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { ESTIMATE_MANUAL_TAX_RATES, defaultValidUntil } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Combobox,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    QuantityStepper,
    Section,
    SegmentedControl,
    Select,
    Skeleton,
    Textarea,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { OrdersPage } from '$lib/orders/access';
  import {
    billDiscount,
    catalogLine,
    draftFrom,
    itemOptions,
    linesInput,
    manualLine,
    type DiscountKind,
    type DraftLine,
  } from './editor';
  import { estimateMoney, rateLabel } from './format';
  import EstimateTotals from './EstimateTotals.svelte';

  /**
   * RX-70: the estimate editor (new and edit). Who it is for (a customer
   * from the business's list, or a walk-in's name), its date and validity,
   * lines from the catalog (variants as their own picks) or typed by hand
   * with a price and GST rate, line and bill discounts, and a note printed
   * on it. Every amount shown is the server's: the lines are priced as they
   * are edited by the till's own engine (`POST …/estimates/price`). Saving
   * prices them again on the server.
   */
  interface Props {
    client: PolicyClient;
    page: OrdersPage;
    estimate?: Estimate | null;
    /** The business may let STAFF search customers (`customers.list`). */
    canPickCustomer: boolean;
    validityDays: number;
    onSaved: (e: Estimate) => void;
    onCancel: () => void;
  }
  let {
    client,
    page: o,
    estimate = null,
    canPickCustomer,
    validityDays,
    onSaved,
    onCancel,
  }: Props = $props();

  // svelte-ignore state_referenced_locally
  const today = dateKey(Date.now(), { timeZone: o.timezone });
  // svelte-ignore state_referenced_locally
  let party = $state<'customer' | 'walk_in'>(
    estimate?.party.walkIn === false ? 'customer' : 'walk_in',
  );
  // svelte-ignore state_referenced_locally
  let customerId = $state(estimate?.party.customerId ?? '');
  // svelte-ignore state_referenced_locally
  let customerLabel = $state(estimate?.party.name ?? '');
  // svelte-ignore state_referenced_locally
  let walkInName = $state(estimate?.party.walkIn ? (estimate.party.name ?? '') : '');
  // svelte-ignore state_referenced_locally
  let issuedOn = $state(estimate?.issuedOn ?? today);
  // svelte-ignore state_referenced_locally
  let validUntil = $state(estimate?.validUntil ?? defaultValidUntil(today, validityDays));
  // svelte-ignore state_referenced_locally
  let notes = $state(estimate?.notes ?? '');
  // svelte-ignore state_referenced_locally
  let lines = $state<DraftLine[]>(estimate ? draftFrom(estimate) : []);
  // svelte-ignore state_referenced_locally
  let discountKind = $state<DiscountKind>(estimate?.discount?.type ?? 'percentage');
  // svelte-ignore state_referenced_locally
  let discountValue = $state(estimate?.discount ? String(estimate.discount.value) : '');
  let saving = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);

  // ── Pickers ────────────────────────────────────────────────────────────
  let itemPick = $state('');
  let itemQuery = $state('');
  let itemOpts = $state<Array<{ value: string; label: string; hint?: string }>>([]);
  // A lookup of what the search returned (not shown, so not reactive).
  const itemsById: Record<string, { id: string; name: string; variants: Record<string, string> }> =
    {};
  async function searchItems(q: string) {
    itemQuery = q;
    try {
      const page = await fetchCatalogItems(client, o.businessId, { q, limit: 20, offset: 0 });
      if (itemQuery !== q) return;
      itemOpts = itemOptions(page.items);
      for (const it of page.items) {
        const variants = Object.fromEntries(
          it.variants.map((v) => [
            v.id,
            it.variantAxes
              .map((a) => v.values[a.key])
              .filter(Boolean)
              .join(' / '),
          ]),
        );
        itemsById[it.id] = { id: it.id, name: it.name, variants };
      }
    } catch {
      itemOpts = [];
    }
  }
  function addItem(value: string) {
    if (!value) return;
    const [itemId, variantId] = value.split('|');
    const item = itemsById[itemId!];
    if (!item) return;
    const variant = variantId
      ? { id: variantId, label: item.variants[variantId] ?? '' }
      : undefined;
    lines = [...lines, catalogLine(item, variant)];
    itemPick = '';
  }

  let customerOpts = $state<Array<{ value: string; label: string; hint?: string }>>([]);
  let customerQuery = $state('');
  async function searchCustomers(q: string) {
    customerQuery = q;
    if (q.trim().length < 2) return;
    try {
      const list = await fetchCustomers(client, o.businessId, { limit: 10 }, q);
      if (customerQuery !== q) return;
      customerOpts = list.customers
        .filter((c) => c.status === 'active')
        .map((c) => ({
          value: c.id,
          label: c.name,
          ...(c.phoneMasked && { hint: c.phoneMasked }),
        }));
    } catch {
      customerOpts = [];
    }
  }
  const customerOptions = $derived(
    customerId && !customerOpts.some((c) => c.value === customerId)
      ? [{ value: customerId, label: customerLabel }, ...customerOpts]
      : customerOpts,
  );
  function pickCustomer(id: string) {
    customerId = id;
    customerLabel = customerOptions.find((c) => c.value === id)?.label ?? '';
  }

  // ── Pricing (server) ───────────────────────────────────────────────────
  const input = $derived(linesInput(lines));
  const discount = $derived(billDiscount(discountKind, discountValue));
  const selectedCustomer = $derived(party === 'customer' && customerId ? customerId : undefined);
  let priced = $state<EstimatePrice | null>(null);
  let pricing = $state(false);
  let priceError = $state<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run = 0;
  $effect(() => {
    const body = input
      ? {
          lines: input,
          ...(discount && { discount }),
          ...(selectedCustomer && { customerId: selectedCustomer }),
        }
      : null;
    clearTimeout(timer);
    if (!body || body.lines.length === 0) {
      priced = null;
      priceError = null;
      return;
    }
    const mine = ++run;
    pricing = true;
    timer = setTimeout(async () => {
      try {
        const res = await priceEstimate(client, o.businessId, body);
        if (mine === run) {
          priced = res;
          priceError = null;
        }
      } catch (e) {
        if (mine === run) priceError = toPresentedError(e).message;
      } finally {
        if (mine === run) pricing = false;
      }
    }, 350);
    return () => clearTimeout(timer);
  });
  const pricedLine = (i: number) => priced?.lines[i] ?? null;

  // ── Validation and save ────────────────────────────────────────────────
  const errors = $derived.by(() => {
    if (!touched) return {} as Record<string, string>;
    const e: Record<string, string> = {};
    if (lines.length === 0) e.lines = m.orders_est_err_no_lines();
    else if (!input) e.lines = m.orders_est_err_line_incomplete();
    if (validUntil < issuedOn) e.validUntil = m.orders_est_err_valid_before();
    if (party === 'customer' && !customerId) e.customer = m.orders_est_err_pick_customer();
    return e;
  });

  function update(key: string, patch: Partial<DraftLine>) {
    lines = lines.map((l) => (l.key === key ? { ...l, ...patch } : l));
  }
  function remove(key: string) {
    lines = lines.filter((l) => l.key !== key);
  }

  async function save() {
    touched = true;
    if (saving || Object.keys(errors).length || !input) return;
    saving = true;
    error = null;
    const forCustomer = party === 'customer' && customerId;
    const body = {
      lines: input,
      issuedOn,
      validUntil,
      notes: notes.trim(),
      ...(forCustomer
        ? { customerId }
        : walkInName.trim()
          ? { walkInName: walkInName.trim() }
          : {}),
      ...(discount ? { discount } : {}),
    };
    try {
      // An edit clears what is no longer chosen (`null`); a new one omits it.
      const saved = estimate
        ? await updateEstimate(client, { businessId: o.businessId, estimateId: estimate.id }, {
            ...body,
            ...(forCustomer ? { walkInName: null } : { customerId: null }),
            ...(walkInName.trim() || forCustomer ? {} : { walkInName: null }),
            ...(discount ? {} : { discount: null }),
          } as never)
        : await createEstimate(client, o.businessId, body);
      onSaved(saved);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      saving = false;
    }
  }

  const rateOptions = ESTIMATE_MANUAL_TAX_RATES.map((r) => ({
    value: String(r),
    label: rateLabel(r),
  }));
  const discountKinds = $derived([
    { value: 'percentage', label: '%' },
    { value: 'fixed', label: o.currency === 'INR' ? '₹' : o.currency },
  ]);
</script>

<form
  class="flex flex-col gap-8"
  novalidate
  onsubmit={(e) => {
    e.preventDefault();
    void save();
  }}
  data-estimate-editor
>
  <Section title={m.orders_est_section_for()} level={2}>
    <div class="flex flex-col gap-4">
      {#if canPickCustomer}
        <SegmentedControl
          aria-label={m.orders_est_section_for()}
          value={party}
          onValueChange={(v) => (party = v as 'customer' | 'walk_in')}
          options={[
            { value: 'customer', label: m.orders_est_party_customer() },
            { value: 'walk_in', label: m.orders_est_party_walk_in() },
          ]}
        />
      {/if}
      {#if party === 'customer' && canPickCustomer}
        <Field.Root invalid={!!errors.customer} class="max-w-md">
          <Field.Label>{m.orders_est_customer()}</Field.Label>
          <Combobox
            options={customerOptions}
            value={customerId}
            placeholder={m.orders_est_customer_search()}
            emptyText={m.orders_est_customer_none()}
            onSearch={(q) => void searchCustomers(q)}
            onValueChange={pickCustomer}
          />
          {#if errors.customer}<Field.Error>{errors.customer}</Field.Error>{/if}
        </Field.Root>
      {:else}
        <Field.Root class="max-w-md">
          <Field.Label>{m.orders_est_walk_in_name()}</Field.Label>
          <Input bind:value={walkInName} maxlength={120} autocomplete="off" />
          <Field.Description>{m.orders_est_walk_in_name_help()}</Field.Description>
        </Field.Root>
      {/if}
      <div class="grid max-w-md grid-cols-2 gap-4">
        <Field.Root>
          <Field.Label>{m.orders_est_date()}</Field.Label>
          <Input type="date" bind:value={issuedOn} max={today} />
        </Field.Root>
        <Field.Root invalid={!!errors.validUntil}>
          <Field.Label>{m.orders_est_valid_until_label()}</Field.Label>
          <Input type="date" bind:value={validUntil} min={issuedOn} />
          {#if errors.validUntil}<Field.Error>{errors.validUntil}</Field.Error>{/if}
        </Field.Root>
      </div>
    </div>
  </Section>

  <Section title={m.orders_est_section_lines()} count={lines.length || null} level={2}>
    <div class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end gap-3">
        <Field.Root class="min-w-64 flex-1 sm:max-w-md">
          <Field.Label>{m.orders_est_add_item()}</Field.Label>
          <Combobox
            options={itemOpts}
            bind:value={itemPick}
            placeholder={m.orders_est_add_item_placeholder()}
            emptyText={m.orders_est_add_item_none()}
            onSearch={(q) => void searchItems(q)}
            onValueChange={addItem}
          />
        </Field.Root>
        <Button
          variant="outline"
          onclick={() => (lines = [...lines, manualLine(0)])}
          data-add-manual
        >
          <Icon name="plus" size={16} />{m.orders_est_add_manual()}
        </Button>
      </div>
      {#if errors.lines}<p class="text-sm text-destructive">{errors.lines}</p>{/if}

      {#if lines.length}
        <ul class="divide-y border-y" data-estimate-lines>
          {#each lines as l, i (l.key)}
            {@const p = pricedLine(i)}
            <li class="flex flex-col gap-3 py-4" data-estimate-line={l.kind}>
              <div class="flex flex-wrap items-start gap-3">
                {#if l.kind === 'manual'}
                  <Field.Root class="min-w-48 flex-1">
                    <Field.Label>{m.orders_est_line_name()}</Field.Label>
                    <Input
                      value={l.name}
                      oninput={(e) => update(l.key, { name: e.currentTarget.value })}
                      maxlength={120}
                    />
                  </Field.Root>
                {:else}
                  <div class="flex min-h-11 min-w-48 flex-1 flex-col justify-center">
                    <span class="font-medium text-foreground">{l.name}</span>
                    {#if p}
                      <span class="text-sm text-muted-foreground tabular-nums"
                        >{m.orders_est_line_each({
                          amount: estimateMoney(p.unitPrice, priced?.currency ?? o.currency),
                          rate: rateLabel(p.taxRate),
                        })}{p.promotionName ? ` · ${p.promotionName}` : ''}</span
                      >
                    {/if}
                  </div>
                {/if}
                <Field.Root class="w-auto">
                  <Field.Label>{m.orders_est_line_qty()}</Field.Label>
                  <QuantityStepper
                    value={l.quantity}
                    label={l.name || m.orders_est_line_name()}
                    min={1}
                    max={999}
                    onValueChange={(v) => update(l.key, { quantity: v })}
                  />
                </Field.Root>
                {#if l.kind === 'manual'}
                  <Field.Root class="w-36">
                    <Field.Label>{m.orders_est_line_price()}</Field.Label>
                    <MoneyInput bind:value={lines[i]!.unitPrice} currency={o.currency} />
                  </Field.Root>
                  <Field.Root class="w-28">
                    <Field.Label>{m.orders_est_line_gst()}</Field.Label>
                    <Select
                      value={l.taxRate}
                      options={rateOptions}
                      onValueChange={(v) => update(l.key, { taxRate: v })}
                    />
                  </Field.Root>
                  <Field.Root class="w-32">
                    <Field.Label>{m.orders_est_line_hsn()}</Field.Label>
                    <Input
                      value={l.taxCode}
                      inputmode="numeric"
                      maxlength={8}
                      oninput={(e) => update(l.key, { taxCode: e.currentTarget.value })}
                    />
                  </Field.Root>
                {/if}
                <Field.Root class="w-52">
                  <Field.Label>{m.orders_est_line_discount()}</Field.Label>
                  <div class="flex gap-2">
                    <Select
                      value={l.discountKind}
                      options={discountKinds}
                      aria-label={m.orders_est_discount_kind()}
                      onValueChange={(v) => update(l.key, { discountKind: v as DiscountKind })}
                      class="w-20 shrink-0"
                    />
                    <Input
                      value={l.discountValue}
                      inputmode="decimal"
                      class="text-right tabular-nums"
                      oninput={(e) => update(l.key, { discountValue: e.currentTarget.value })}
                    />
                  </div>
                </Field.Root>
                <div class="ml-auto flex min-h-11 items-end gap-2 self-end">
                  <span class="min-w-24 text-right font-medium text-foreground tabular-nums">
                    {#if p}{estimateMoney(
                        (Number(p.amount) - Number(p.discountAmount)).toFixed(2),
                        priced?.currency ?? o.currency,
                      )}{:else if pricing}<Skeleton class="h-5 w-20" />{/if}
                  </span>
                  <IconButton
                    icon="trash"
                    variant="ghost"
                    label={m.orders_est_line_remove({ name: l.name || m.orders_est_line_name() })}
                    onclick={() => remove(l.key)}
                  />
                </div>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </Section>

  <Section title={m.orders_est_section_terms()} level={2}>
    <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div class="flex flex-col gap-4">
        <Field.Root class="max-w-xs">
          <Field.Label>{m.orders_est_bill_discount()}</Field.Label>
          <div class="flex gap-2">
            <Select
              value={discountKind}
              options={discountKinds}
              aria-label={m.orders_est_discount_kind()}
              onValueChange={(v) => (discountKind = v as DiscountKind)}
              class="w-20 shrink-0"
            />
            <Input bind:value={discountValue} inputmode="decimal" class="text-right tabular-nums" />
          </div>
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.orders_est_notes()}</Field.Label>
          <Textarea bind:value={notes} rows={4} maxlength={2000} />
          <Field.Description>{m.orders_est_notes_help()}</Field.Description>
        </Field.Root>
      </div>
      <div class="flex flex-col gap-2" aria-live="polite">
        {#if priceError}
          <Alert tone="destructive">{priceError}</Alert>
        {:else if priced}
          <EstimateTotals totals={priced.totals} currency={priced.currency} />
          <p class="text-xs text-muted-foreground">{m.orders_est_gst_not_posted()}</p>
        {:else if pricing}
          <Skeleton class="h-24 w-full" />
        {:else}
          <p class="text-sm text-muted-foreground">{m.orders_est_totals_empty()}</p>
        {/if}
      </div>
    </div>
  </Section>

  {#if error}<Alert tone="destructive">{error}</Alert>{/if}
  <div class="flex flex-wrap justify-end gap-3 border-t pt-4">
    <Button variant="outline" onclick={onCancel}>{m.common_cancel()}</Button>
    <Button type="submit" loading={saving} disabled={saving} data-save-estimate>
      {estimate ? m.orders_est_save_changes() : m.orders_est_save()}
    </Button>
  </div>
</form>
