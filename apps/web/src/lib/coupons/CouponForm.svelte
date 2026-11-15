<script lang="ts">
  import {
    ApiError,
    createCoupon,
    dateKey,
    formatCount,
    formatDateKey,
    formatMoney,
    generateCouponCode,
    invalidateCoupons,
    timeZoneLabel,
    toPresentedError,
    updateCoupon,
    type CouponInput,
    type CouponPatch,
    type CouponView,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Checkbox,
    Field,
    Icon,
    Input,
    MoneyInput,
    RadioGroup,
    Switch,
    cn,
    toast,
    type RadioOption,
  } from '@ocopus/ui';
  import { tick } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import type { CouponsAccess, CouponsPage } from './access';
  import {
    COUPON_CHANNELS,
    businessDay,
    channelsInWords,
    cleanCode,
    ruleInWords,
    type CouponChannel,
    type DiscountType,
  } from './format';

  /**
   * The coupon builder (customers-brief §5.5, Shopify create-discount layout):
   * the rules on the left, a summary rail on the right that restates them in
   * words, in the business currency and timezone, and one Save. The same form
   * edits a coupon; edits apply to new redemptions only (§9). Dates are
   * business-timezone days: the server starts `validFrom` at 00:00 and ends
   * `validUntil` at 23:59:59 on that day.
   */
  interface Props {
    page: CouponsPage;
    access: CouponsAccess;
    client: PolicyClient;
    /** Edit this one; omit to create. */
    coupon?: CouponView | null;
    onSaved?: (c: CouponView) => void;
  }
  let { page: p, access, client, coupon = null, onSaved }: Props = $props();
  const queryClient = useQueryClient();
  /** An example code (a code, not a word: the same in every language). */
  const CODE_EXAMPLE = 'DIWALI10';

  interface Draft {
    code: string;
    description: string;
    type: DiscountType;
    value: string;
    cap: string;
    minimum: 'none' | 'amount';
    minAmount: string;
    limitTotal: boolean;
    totalLimit: string;
    limitPerCustomer: boolean;
    perCustomer: string;
    firstOrderOnly: boolean;
    start: string;
    hasEnd: boolean;
    end: string;
    channels: CouponChannel[];
    active: boolean;
  }

  const todayKey = $derived(dateKey(Date.now(), { timeZone: p.timezone }));
  const zoneLabel = $derived(timeZoneLabel(p.timezone));

  function draftOf(c: CouponView | null): Draft {
    const end = c ? businessDay(c.validUntil, p.timezone) : null;
    return {
      code: c?.code ?? '',
      description: c?.description ?? '',
      type: (c?.discountType as DiscountType | undefined) ?? 'percent',
      value: c && c.discountType !== 'free_delivery' ? String(c.discountValue) : '',
      cap: c?.maxDiscount ? String(c.maxDiscount) : '',
      minimum: c && c.minOrderValue > 0 ? 'amount' : 'none',
      minAmount: c && c.minOrderValue > 0 ? String(c.minOrderValue) : '',
      limitTotal: !!c?.totalRedemptionLimit,
      totalLimit: c?.totalRedemptionLimit ? String(c.totalRedemptionLimit) : '',
      limitPerCustomer: !!c?.perCustomerLimit,
      perCustomer: c?.perCustomerLimit ? String(c.perCustomerLimit) : '1',
      firstOrderOnly: c?.firstOrderOnly ?? false,
      start: c ? (businessDay(c.validFrom, p.timezone) ?? '') : todayKey,
      hasEnd: !!end,
      end: end ?? '',
      channels: c
        ? COUPON_CHANNELS.map((x) => x.value).filter((x) => c.channels.includes(x))
        : ['pos', 'qr', 'online'],
      active: c?.active ?? true,
    };
  }

  // Reset when the coupon changes (a save refetches it).
  let d = $state<Draft>(draftOf(null));
  let initial = $state('');
  $effect.pre(() => {
    const next = draftOf(coupon);
    d = next;
    initial = JSON.stringify(next);
  });

  let touched = $state(false);
  let busy = $state(false);
  let formError = $state<string | null>(null);
  let codeTaken = $state<string | null>(null);

  const editable = $derived(coupon ? access.edit : access.create);
  const dirty = $derived(JSON.stringify(d) !== initial);

  const typeOptions = $derived<RadioOption[]>([
    { value: 'percent', label: m.coupons_type_percent() },
    { value: 'flat', label: m.coupons_type_flat() },
    ...(access.delivery || coupon?.discountType === 'free_delivery'
      ? [
          {
            value: 'free_delivery',
            label: m.coupons_rule_free_delivery(),
            description: m.coupons_type_free_delivery_desc(),
          },
        ]
      : []),
  ]);
  const minimumOptions = $derived<RadioOption[]>([
    { value: 'none', label: m.coupons_min_none() },
    { value: 'amount', label: m.coupons_min_amount() },
  ]);

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 7);
  const decimal = (v: string) => {
    const clean = v.replace(/[^\d.]/g, '');
    const [whole = '', ...rest] = clean.split('.');
    return rest.length ? `${whole}.${rest.join('').slice(0, 2)}` : whole;
  };
  const positive = (v: string) => v.trim() !== '' && Number(v) > 0;

  // ——— validation (the server re-checks every rule) ———
  const errors = $derived.by(() => {
    const e: Partial<Record<string, string>> = {};
    if (codeTaken) e.code = codeTaken;
    else if (!d.code) e.code = m.coupons_err_code();
    if (d.type === 'percent') {
      if (!positive(d.value)) e.value = m.coupons_err_percent();
      else if (Number(d.value) > 100) e.value = m.coupons_err_percent_max();
      if (d.cap.trim() !== '' && !positive(d.cap)) e.cap = m.coupons_err_cap();
    } else if (d.type === 'flat' && !positive(d.value)) {
      e.value = m.coupons_err_amount();
    }
    if (d.minimum === 'amount' && !positive(d.minAmount)) e.minAmount = m.coupons_err_min();
    if (d.limitTotal && !(Number(d.totalLimit) >= 1)) e.totalLimit = m.coupons_err_total();
    if (d.limitTotal && coupon && Number(d.totalLimit) < coupon.redemptionCount) {
      e.totalLimit = m.coupons_err_total_used({ count: coupon.redemptionCount });
    }
    if (d.limitPerCustomer && !(Number(d.perCustomer) >= 1))
      e.perCustomer = m.coupons_err_per_customer();
    if (d.hasEnd && !d.end) e.end = m.coupons_err_end();
    else if (d.hasEnd && d.start && d.end < d.start) e.end = m.coupons_err_end_before();
    if (d.channels.length === 0) e.channels = m.coupons_err_channels();
    return e;
  });
  const shown = $derived(touched ? errors : codeTaken ? { code: codeTaken } : {});

  function body(): CouponInput & CouponPatch {
    const money = d.type !== 'free_delivery';
    return {
      code: d.code,
      description: d.description.trim(),
      discountType: d.type,
      discountValue: money ? Number(d.value) : 0,
      maxDiscount: d.type === 'percent' && d.cap.trim() !== '' ? Number(d.cap) : null,
      minOrderValue: d.minimum === 'amount' ? Number(d.minAmount) : 0,
      firstOrderOnly: d.firstOrderOnly,
      totalRedemptionLimit: d.limitTotal ? Number(d.totalLimit) : null,
      perCustomerLimit: d.limitPerCustomer ? Number(d.perCustomer) : null,
      validFrom: d.start || null,
      validUntil: d.hasEnd && d.end ? d.end : null,
      channels: d.channels,
      active: d.active,
    } as CouponInput & CouponPatch;
  }

  /** The create body leaves the empty rules out rather than sending nulls. */
  function createBody(): CouponInput {
    const b = body() as Record<string, unknown>;
    for (const k of Object.keys(b)) if (b[k] === null || b[k] === '') delete b[k];
    return b as CouponInput;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy || !editable || Object.keys(errors).length > 0) {
      if (Object.keys(errors).length > 0) {
        const first = document.querySelector<HTMLElement>('input[aria-invalid="true"]');
        first?.focus();
      }
      return;
    }
    busy = true;
    formError = null;
    try {
      const saved = coupon
        ? await updateCoupon(client, p.businessId, coupon.id, body())
        : await createCoupon(client, p.businessId, createBody());
      await invalidateCoupons(queryClient, p.businessId);
      toast.success(
        coupon
          ? m.coupons_saved_toast({ code: saved.code })
          : m.coupons_created_toast({ code: saved.code }),
      );
      touched = false;
      onSaved?.(saved);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'COUPON_CODE_EXISTS') {
        codeTaken = m.coupons_code_taken({ code: d.code });
        await tick();
        document.querySelector<HTMLElement>('input[aria-invalid="true"]')?.focus();
      } else {
        formError = toPresentedError(e).message;
      }
    } finally {
      busy = false;
    }
  }

  function setChannel(c: CouponChannel, on: boolean) {
    d.channels = COUPON_CHANNELS.map((x) => x.value).filter((x) =>
      x === c ? on : d.channels.includes(x),
    );
  }

  // ——— the summary rail ———
  const day = (key: string) => formatDateKey(key);
  const rule = $derived(
    d.type !== 'free_delivery' && !positive(d.value)
      ? d.type === 'percent'
        ? m.coupons_rule_percent_off()
        : m.coupons_rule_amount_off()
      : ruleInWords(
          {
            discountType: d.type,
            discountValue: d.value,
            maxDiscount: positive(d.cap) ? d.cap : null,
          },
          p.currency,
        ),
  );
  const summary = $derived.by(() => {
    const lines: string[] = [];
    lines.push(
      d.type === 'free_delivery' ? m.coupons_sum_delivery_only() : m.coupons_sum_subtotal(),
    );
    lines.push(
      d.minimum === 'amount' && positive(d.minAmount)
        ? m.coupons_sum_min({ amount: formatMoney(d.minAmount, p.currency) })
        : m.coupons_sum_no_min(),
    );
    lines.push(d.firstOrderOnly ? m.coupons_first_order_only() : m.coupons_all_customers());
    lines.push(
      d.limitTotal && Number(d.totalLimit) >= 1
        ? m.coupons_sum_total({ count: formatCount(Number(d.totalLimit)) })
        : m.coupons_sum_no_total(),
    );
    if (d.limitPerCustomer && Number(d.perCustomer) >= 1) {
      const n = Number(d.perCustomer);
      lines.push(n === 1 ? m.coupons_sum_once_per() : m.coupons_sum_per({ count: n }));
    }
    const start = !d.start
      ? m.coupons_sum_active_now()
      : d.start === todayKey
        ? m.coupons_sum_active_today()
        : d.start < todayKey
          ? m.coupons_sum_active_since({ day: day(d.start) })
          : m.coupons_sum_starts({ day: day(d.start) });
    lines.push(
      d.hasEnd && d.end
        ? m.coupons_sum_until({ start, day: day(d.end), zone: zoneLabel })
        : m.coupons_sum_no_end({ start }),
    );
    lines.push(channelsInWords(d.channels));
    return lines;
  });
  const needsCustomer = $derived(d.limitPerCustomer || d.firstOrderOnly);
</script>

{#snippet section(id: string, title: string, description: string | null)}
  <div class="flex flex-col gap-1">
    <h2 {id} class="text-base font-semibold text-foreground">{title}</h2>
    {#if description}<p class="text-sm leading-6 text-muted-foreground">{description}</p>{/if}
  </div>
{/snippet}

<form
  class="grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem]"
  onsubmit={submit}
  novalidate
>
  <div class="flex min-w-0 flex-col">
    {#if formError}
      <Alert tone="destructive" title={m.coupons_save_error()} class="mb-6">{formError}</Alert>
    {/if}
    {#if coupon && editable}
      <p class="mb-6 text-sm leading-6 text-muted-foreground">
        {m.coupons_changes_new_only()}{coupon.redemptionCount > 0
          ? ` ${m.coupons_changes_keep({ code: coupon.code })}`
          : ''}
      </p>
    {/if}

    <fieldset disabled={!editable || busy} class="flex min-w-0 flex-col">
      <legend class="sr-only">{m.coupons_rules_legend()}</legend>

      <section class="flex flex-col gap-5 pb-8">
        <Field.Root invalid={!!shown.code} required>
          <Field.Label>{m.coupons_code()}</Field.Label>
          <div class="flex gap-2">
            <Input
              bind:value={
                () => d.code,
                (v) => {
                  d.code = cleanCode(v ?? '');
                  codeTaken = null;
                }
              }
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              maxlength={40}
              class="font-mono tracking-wide uppercase"
              placeholder={CODE_EXAMPLE}
            />
            <Button
              type="button"
              variant="outline"
              onclick={() => {
                d.code = generateCouponCode();
                codeTaken = null;
              }}><Icon name="surprise" size={16} />{m.coupons_generate()}</Button
            >
          </div>
          <Field.Description>{m.coupons_code_hint()}</Field.Description>
          <Field.Error message={shown.code} />
        </Field.Root>
        <Field.Root>
          <Field.Label
            >{m.coupons_note_label()}
            <span class="font-normal text-muted-foreground">{m.coupons_optional_paren()}</span
            ></Field.Label
          >
          <Input
            bind:value={d.description}
            maxlength={160}
            placeholder={m.coupons_note_placeholder()}
          />
          <Field.Description>{m.coupons_note_hint()}</Field.Description>
        </Field.Root>
      </section>

      <section aria-labelledby="cp-value" class="flex flex-col gap-5 border-t py-8">
        {@render section('cp-value', m.coupons_discount(), null)}
        <Field.Root>
          <Field.Label>{m.coupons_type()}</Field.Label>
          <RadioGroup
            options={typeOptions}
            bind:value={() => d.type, (v) => (d.type = v as DiscountType)}
          />
        </Field.Root>
        {#if d.type === 'percent'}
          <div class="grid gap-5 sm:grid-cols-2">
            <Field.Root invalid={!!shown.value} required>
              <Field.Label>{m.coupons_rule_percent_off()}</Field.Label>
              <div class="relative">
                <Input
                  bind:value={() => d.value, (v) => (d.value = decimal(v ?? ''))}
                  inputmode="decimal"
                  class="pr-9 tabular-nums"
                />
                <span
                  aria-hidden="true"
                  class="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground"
                  >%</span
                >
              </div>
              <Field.Error message={shown.value} />
            </Field.Root>
            <Field.Root invalid={!!shown.cap}>
              <Field.Label
                >{m.coupons_cap()}
                <span class="font-normal text-muted-foreground">{m.coupons_optional_paren()}</span
                ></Field.Label
              >
              <MoneyInput bind:value={d.cap} currency={p.currency} />
              <Field.Description>{m.coupons_cap_hint()}</Field.Description>
              <Field.Error message={shown.cap} />
            </Field.Root>
          </div>
        {:else if d.type === 'flat'}
          <Field.Root invalid={!!shown.value} required class="sm:max-w-[calc(50%-0.625rem)]">
            <Field.Label>{m.coupons_rule_amount_off()}</Field.Label>
            <MoneyInput bind:value={d.value} currency={p.currency} />
            <Field.Description>{m.coupons_amount_hint()}</Field.Description>
            <Field.Error message={shown.value} />
          </Field.Root>
        {/if}
      </section>

      <section aria-labelledby="cp-min" class="flex flex-col gap-5 border-t py-8">
        {@render section('cp-min', m.coupons_min_order(), m.coupons_min_order_hint())}
        <Field.Root>
          <Field.Label class="sr-only">{m.coupons_min_order()}</Field.Label>
          <RadioGroup
            options={minimumOptions}
            bind:value={() => d.minimum, (v) => (d.minimum = v as Draft['minimum'])}
          />
        </Field.Root>
        {#if d.minimum === 'amount'}
          <Field.Root invalid={!!shown.minAmount} required class="sm:max-w-[calc(50%-0.625rem)]">
            <Field.Label>{m.coupons_min_subtotal()}</Field.Label>
            <MoneyInput bind:value={d.minAmount} currency={p.currency} />
            <Field.Error message={shown.minAmount} />
          </Field.Root>
        {/if}
      </section>

      <section aria-labelledby="cp-limits" class="flex flex-col gap-4 border-t py-8">
        {@render section('cp-limits', m.coupons_limits(), null)}
        <div class="flex flex-col gap-3">
          <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
            <Checkbox bind:checked={d.limitTotal} />
            <Field.Label class="font-normal">{m.coupons_limit_total()}</Field.Label>
          </Field.Root>
          {#if d.limitTotal}
            <Field.Root invalid={!!shown.totalLimit} class="pl-8 sm:max-w-64">
              <Field.Label class="sr-only">{m.coupons_total_uses()}</Field.Label>
              <Input
                bind:value={() => d.totalLimit, (v) => (d.totalLimit = digits(v ?? ''))}
                inputmode="numeric"
                class="tabular-nums"
                placeholder="100"
              />
              {#if coupon}<Field.Description
                  >{m.coupons_used_so_far({ count: coupon.redemptionCount })}</Field.Description
                >{/if}
              <Field.Error message={shown.totalLimit} />
            </Field.Root>
          {/if}
          <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
            <Checkbox bind:checked={d.limitPerCustomer} />
            <Field.Label class="font-normal">{m.coupons_limit_per_customer()}</Field.Label>
          </Field.Root>
          {#if d.limitPerCustomer}
            <Field.Root invalid={!!shown.perCustomer} class="pl-8 sm:max-w-64">
              <Field.Label class="sr-only">{m.coupons_uses_per_customer()}</Field.Label>
              <Input
                bind:value={() => d.perCustomer, (v) => (d.perCustomer = digits(v ?? ''))}
                inputmode="numeric"
                class="tabular-nums"
              />
              <Field.Error message={shown.perCustomer} />
            </Field.Root>
          {/if}
          <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
            <Checkbox bind:checked={d.firstOrderOnly} />
            <Field.Label class="font-normal">{m.coupons_first_order_only()}</Field.Label>
          </Field.Root>
        </div>
        {#if needsCustomer}
          <p class="flex items-start gap-2 text-sm leading-6 text-muted-foreground">
            <Icon name="info" size={16} class="mt-1 shrink-0" />
            <span>{m.coupons_needs_customer_hint()}</span>
          </p>
        {/if}
      </section>

      <section aria-labelledby="cp-dates" class="flex flex-col gap-5 border-t py-8">
        {@render section(
          'cp-dates',
          m.coupons_active_dates(),
          m.coupons_dates_hint({ business: p.businessName, zone: zoneLabel }),
        )}
        <div class="grid gap-5 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>{m.coupons_start_date()}</Field.Label>
            <Input type="date" bind:value={d.start} min={coupon ? undefined : todayKey} />
            {#if !d.start}<Field.Description>{m.coupons_start_empty()}</Field.Description>{/if}
          </Field.Root>
          {#if d.hasEnd}
            <Field.Root invalid={!!shown.end}>
              <Field.Label>{m.coupons_end_date()}</Field.Label>
              <Input type="date" bind:value={d.end} min={d.start || todayKey} />
              <Field.Error message={shown.end} />
            </Field.Root>
          {/if}
        </div>
        <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
          <Checkbox
            bind:checked={
              () => d.hasEnd,
              (v) => {
                d.hasEnd = v;
                if (!v) d.end = '';
              }
            }
          />
          <Field.Label class="font-normal">{m.coupons_set_end()}</Field.Label>
        </Field.Root>
      </section>

      <section aria-labelledby="cp-channels" class="flex flex-col gap-4 border-t py-8">
        {@render section('cp-channels', m.coupons_where(), null)}
        <Field.Root invalid={!!shown.channels}>
          <Field.Label class="sr-only">{m.coupons_channels()}</Field.Label>
          <div class="flex flex-wrap gap-x-8 gap-y-1">
            {#each COUPON_CHANNELS as c (c.value)}
              <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
                <Checkbox
                  checked={d.channels.includes(c.value)}
                  onCheckedChange={(v) => setChannel(c.value, v === true)}
                />
                <Field.Label class="font-normal">{c.label}</Field.Label>
              </Field.Root>
            {/each}
          </div>
          <Field.Error message={shown.channels} />
        </Field.Root>
      </section>

      <section aria-labelledby="cp-status" class="border-t pt-8">
        <h2 id="cp-status" class="sr-only">{m.coupons_status()}</h2>
        <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label class="text-sm font-medium text-foreground"
              >{m.coupons_status_active()}</Field.Label
            >
            <Field.Description>
              {d.active ? m.coupons_active_on() : m.coupons_active_off()}
            </Field.Description>
          </div>
          <Switch bind:checked={d.active} class="mt-0.5" />
        </Field.Root>
      </section>
    </fieldset>
  </div>

  <aside
    aria-labelledby="cp-summary"
    class="flex flex-col gap-4 rounded-xl border bg-card p-5 lg:sticky lg:top-6"
  >
    <h2 id="cp-summary" class="text-sm font-medium text-muted-foreground">
      {m.coupons_summary()}
    </h2>
    <div class="flex flex-col gap-1">
      <p
        class={cn(
          'text-lg break-all',
          d.code
            ? 'font-mono font-semibold tracking-wide text-foreground'
            : 'font-normal text-muted-foreground',
        )}
      >
        {d.code || m.coupons_no_code()}
      </p>
      <p class="text-[0.9375rem] text-foreground tabular-nums">{rule}</p>
    </div>
    <ul class="flex flex-col gap-2 border-t pt-4 text-sm leading-6 text-foreground" role="list">
      {#each summary as line (line)}
        <li class="flex gap-2.5">
          <span aria-hidden="true" class="mt-2.5 size-1 shrink-0 rounded-full bg-muted-foreground"
          ></span>{line}
        </li>
      {/each}
      {#if needsCustomer}
        <li class="flex gap-2.5">
          <span aria-hidden="true" class="mt-2.5 size-1 shrink-0 rounded-full bg-muted-foreground"
          ></span>{m.coupons_needs_customer()}
        </li>
      {/if}
    </ul>
    <ul
      class="flex flex-col gap-2 border-t pt-4 text-sm leading-6 text-muted-foreground"
      role="list"
    >
      <li class="flex gap-2.5">
        <Icon name="x-circle" size={16} class="mt-1 shrink-0" />{m.coupons_no_combine()}
      </li>
      {#if access.loyalty}
        <li class="flex gap-2.5">
          <Icon name="check-circle" size={16} class="mt-1 shrink-0" />{m.coupons_points_on_top()}
        </li>
      {/if}
      {#if !d.active}
        <li class="flex gap-2.5 text-foreground">
          <Icon
            name="pending"
            size={16}
            class="mt-1 shrink-0 text-warning"
          />{m.coupons_switched_off()}
        </li>
      {/if}
    </ul>
    {#if editable}
      <Button
        type="submit"
        size="lg"
        class="w-full max-lg:hidden"
        disabled={busy || (coupon ? !dirty : !d.code.trim())}
        >{busy
          ? m.common_saving()
          : coupon
            ? m.coupons_save_changes()
            : m.coupons_save_coupon()}</Button
      >
    {/if}
  </aside>

  {#if editable}
    <div
      class="sticky bottom-[var(--shell-bottom-inset,0px)] z-20 -mx-1 flex items-center justify-end gap-2 border-t bg-background/95 px-1 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:hidden"
    >
      <Button
        type="submit"
        size="lg"
        class="w-full sm:w-auto"
        disabled={busy || (coupon ? !dirty : !d.code.trim())}
        >{busy
          ? m.common_saving()
          : coupon
            ? m.coupons_save_changes()
            : m.coupons_save_coupon()}</Button
      >
    </div>
  {/if}
</form>
