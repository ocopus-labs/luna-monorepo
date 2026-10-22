<script lang="ts">
  import {
    fromWeekHours,
    saveOnlineStore,
    settingsKeys,
    toPresentedError,
    toWeekHours,
    uiDateLocale,
    validateDayHours,
    type OnlineStoreSettings,
    type WeekHours,
  } from '@ocopus/client-core';
  import { WEEKDAYS, type Weekday } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Field, Icon, MoneyInput, RadioGroup, Switch, TimeInput } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { onlineStoreQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Online store › Delivery (plan §6.3, CX6; MANAGER+): delivery
   * on/off, free delivery above an amount, cash-on-delivery rules (the
   * "verified phone" switch defaults on), delivery hours, and the rider
   * options. Fees live on the zones and distance bands (linked); the arrival
   * window is prep time plus their extra minutes. One form over the online
   * store section (`settings.ordering.onlineOrdering.delivery`, merged key
   * by key on save).
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const access = $derived(ws.access);
  const store = onlineStoreQuery(ws);
  const forms = new PageForms();

  const DAY_INDEX: Record<Weekday, number> = {
    Monday: 1,
    Tuesday: 2,
    Wednesday: 3,
    Thursday: 4,
    Friday: 5,
    Saturday: 6,
    Sunday: 7,
  };
  const dayName = (day: Weekday) =>
    new Intl.DateTimeFormat(uiDateLocale(), { weekday: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, 0, DAY_INDEX[day])),
    );

  interface Draft {
    acceptsDelivery: boolean;
    freeAbove: string;
    codDelivery: boolean;
    codTakeaway: boolean;
    codCap: string;
    codNeedsVerifiedPhone: boolean;
    firstOrderPrepaid: boolean;
    customHours: boolean;
    week: WeekHours;
    liveLocation: boolean;
    riderSms: boolean;
  }
  const amount = (n: number | null) => (n === null ? '' : String(n));
  const toDraft = (s: OnlineStoreSettings): Draft => ({
    acceptsDelivery: s.acceptsDelivery,
    freeAbove: amount(s.delivery.freeAbove),
    codDelivery: s.delivery.codFor.delivery,
    codTakeaway: s.delivery.codFor.takeaway,
    codCap: amount(s.delivery.codCap),
    codNeedsVerifiedPhone: s.delivery.codNeedsVerifiedPhone,
    firstOrderPrepaid: s.delivery.firstOrderPrepaid,
    customHours: s.delivery.windows !== null,
    week: toWeekHours(
      (s.delivery.windows as Record<string, { open: string; close: string; isClosed: boolean }> | null) ?? null,
    ),
    liveLocation: s.delivery.liveLocation,
    riderSms: s.delivery.riderSms,
  });

  const money = (raw: string): number | null | 'bad' => {
    if (!raw.trim()) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : 'bad';
  };

  const form = forms.add(
    new SectionForm<Draft>({
      label: m.settings_rail_delivery,
      seed: () => (store.data ? toDraft(store.data) : null),
      editable: () => access.sections.delivery.write,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (money(d.freeAbove) === 'bad') e.freeAbove = m.settings_delivery_err_amount();
        if (money(d.codCap) === 'bad') e.codCap = m.settings_delivery_err_amount();
        if (d.customHours) {
          for (const day of WEEKDAYS) {
            const problem = validateDayHours(d.week[day]);
            if (problem) e[day] = problem;
          }
          if (WEEKDAYS.every((day) => d.week[day].closed)) e.hours = m.settings_delivery_err_no_days();
        }
        return e;
      },
      save: async (d) => {
        const saved = await saveOnlineStore(ws.client, ws.businessId, {
          acceptsDelivery: d.acceptsDelivery,
          delivery: {
            freeAbove: money(d.freeAbove) as number | null,
            codCap: money(d.codCap) as number | null,
            codNeedsVerifiedPhone: d.codNeedsVerifiedPhone,
            firstOrderPrepaid: d.firstOrderPrepaid,
            codFor: { delivery: d.codDelivery, takeaway: d.codTakeaway },
            windows: d.customHours ? fromWeekHours(d.week) : null,
            liveLocation: d.liveLocation,
            riderSms: d.riderSms,
          },
          expectedVersion: store.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(settingsKeys.onlineStore(ws.businessId), saved);
        return toDraft(saved);
      },
      refetch: () => store.refetch(),
    }),
  );

  const fe = $derived(form.visibleErrors);
  const hoursOptions = $derived([
    { value: 'business', label: m.settings_delivery_hours_same(), description: m.settings_delivery_hours_same_desc() },
    { value: 'custom', label: m.settings_delivery_hours_custom(), description: m.settings_delivery_hours_custom_desc() },
  ]);
  const zonesHref = $derived(`${ws.tenant}/delivery/zones`);

  function setDay(day: Weekday, patch: Partial<WeekHours[Weekday]>) {
    if (!form.draft) return;
    form.draft.week = { ...form.draft.week, [day]: { ...form.draft.week[day], ...patch } };
  }
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_delivery(), app: env.PUBLIC_APP_NAME })}</title></svelte:head
>

<PageHeader title={m.settings_rail_delivery()} lead={m.settings_delivery_lead()} />

{#if store.isError}
  <SectionError
    what={m.settings_delivery_noun()}
    message={toPresentedError(store.error).message}
    onRetry={() => store.refetch()}
    retrying={store.isFetching}
  />
{:else if !form.loaded || !form.draft}
  <FormSkeleton rows={6} toggles />
{:else}
  {@const d = form.draft}
  {@const ro = !form.editable}
  <SettingsBlock id="orders" title={m.settings_delivery_orders()} description={m.settings_delivery_orders_desc()}>
    <ConflictAlert {form} />
    {#if d.acceptsDelivery && !store.data?.enabled}
      <Alert tone="info">{m.settings_delivery_store_off()}</Alert>
    {/if}
    <ul class="flex flex-col divide-y border-y">
      <li class="py-4">
        <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_delivery_take()}</Field.Label>
            <Field.Description>{d.acceptsDelivery ? m.settings_delivery_take_on() : m.settings_delivery_take_off()}</Field.Description>
          </div>
          <Switch bind:checked={d.acceptsDelivery} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
    </ul>
  </SettingsBlock>

  <SettingsBlock id="fees" title={m.settings_delivery_fees()} description={m.settings_delivery_fees_desc()}>
    <div class="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" href="{zonesHref}?view=bands">
        <Icon name="map-point" size={16} />
        {m.settings_delivery_open_bands()}
      </Button>
      <Button variant="outline" size="sm" href={zonesHref}>
        <Icon name="floor-plan" size={16} />
        {m.settings_delivery_open_zones()}
      </Button>
    </div>
    <Field.Root invalid={!!fe.freeAbove} disabled={ro} class="max-w-xs">
      <Field.Label>{m.settings_delivery_free_above()}</Field.Label>
      <MoneyInput bind:value={d.freeAbove} currency={ws.currency} disabled={ro} />
      <Field.Description>{m.settings_delivery_free_above_hint()}</Field.Description>
      <Field.Error message={fe.freeAbove} />
    </Field.Root>
    <p class="text-sm text-muted-foreground">{m.settings_delivery_fee_gst()}</p>
  </SettingsBlock>

  <SettingsBlock id="eta" title={m.settings_delivery_eta()} description={m.settings_delivery_eta_desc()}>
    <p class="text-sm text-foreground">
      {m.settings_delivery_eta_body({ minutes: String(store.data?.estimatedPrepTime ?? 30) })}
    </p>
    <div>
      <Button variant="outline" size="sm" href="{ws.base}/online-ordering">{m.settings_delivery_eta_prep()}</Button>
    </div>
  </SettingsBlock>

  <SettingsBlock id="cod" title={m.settings_delivery_cod()} description={m.settings_delivery_cod_desc()}>
    <ul class="flex flex-col divide-y border-y">
      <li class="py-4">
        <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_delivery_cod_delivery()}</Field.Label>
            <Field.Description>{m.settings_delivery_cod_delivery_desc()}</Field.Description>
          </div>
          <Switch bind:checked={d.codDelivery} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
      <li class="py-4">
        <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_delivery_cod_takeaway()}</Field.Label>
            <Field.Description>{m.settings_delivery_cod_takeaway_desc()}</Field.Description>
          </div>
          <Switch bind:checked={d.codTakeaway} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
      <li class="py-4" data-testid="cod-verified-phone">
        <Field.Root
          orientation="horizontal"
          disabled={ro || (!d.codDelivery && !d.codTakeaway)}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_delivery_cod_phone()}</Field.Label>
            <Field.Description>{m.settings_delivery_cod_phone_desc()}</Field.Description>
          </div>
          <Switch
            bind:checked={d.codNeedsVerifiedPhone}
            disabled={ro || (!d.codDelivery && !d.codTakeaway)}
            class="mt-0.5"
          />
        </Field.Root>
      </li>
      <li class="py-4">
        <Field.Root
          orientation="horizontal"
          disabled={ro || !d.codDelivery}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_delivery_cod_first()}</Field.Label>
            <Field.Description>{m.settings_delivery_cod_first_desc()}</Field.Description>
          </div>
          <Switch bind:checked={d.firstOrderPrepaid} disabled={ro || !d.codDelivery} class="mt-0.5" />
        </Field.Root>
      </li>
    </ul>
    <Field.Root invalid={!!fe.codCap} disabled={ro || !d.codDelivery} class="max-w-xs">
      <Field.Label>{m.settings_delivery_cod_cap()}</Field.Label>
      <MoneyInput bind:value={d.codCap} currency={ws.currency} disabled={ro || !d.codDelivery} />
      <Field.Description>{m.settings_delivery_cod_cap_hint()}</Field.Description>
      <Field.Error message={fe.codCap} />
    </Field.Root>
  </SettingsBlock>

  <SettingsBlock id="hours" title={m.settings_delivery_hours()} description={m.settings_delivery_hours_desc()}>
    <Field.Root disabled={ro}>
      <Field.Label class="sr-only">{m.settings_delivery_hours()}</Field.Label>
      <RadioGroup
        options={hoursOptions}
        bind:value={() => (d.customHours ? 'custom' : 'business'), (v) => (d.customHours = v === 'custom')}
        disabled={ro}
      />
    </Field.Root>
    {#if d.customHours}
      {#if fe.hours}<p class="text-sm font-medium text-destructive" role="alert">{fe.hours}</p>{/if}
      <ul class="flex flex-col divide-y border-y" aria-label={m.settings_delivery_hours()}>
        {#each WEEKDAYS as day (day)}
          {@const h = d.week[day]}
          <li class="flex flex-col gap-3 py-3.5 lg:flex-row lg:items-center lg:gap-6">
            <Field.Root orientation="horizontal" disabled={ro} class="w-36 shrink-0 flex-nowrap items-center gap-3">
              <Switch
                bind:checked={() => !h.closed, (open) => setDay(day, { closed: !open })}
                disabled={ro}
                aria-label={m.settings_delivery_day_on({ day: dayName(day) })}
              />
              <Field.Label class="text-sm font-medium text-foreground">{dayName(day)}</Field.Label>
            </Field.Root>
            {#if h.closed}
              <p class="text-sm text-muted-foreground">{m.settings_delivery_day_off()}</p>
            {:else}
              <div class="flex flex-1 flex-col gap-1.5">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Field.Root invalid={!!fe[day]} disabled={ro} class="w-32 shrink-0">
                    <Field.Label class="sr-only">{m.settings_hours_day_opens({ day: dayName(day) })}</Field.Label>
                    <TimeInput bind:value={() => h.open, (v) => setDay(day, { open: v })} disabled={ro} />
                  </Field.Root>
                  <span class="text-sm text-muted-foreground" aria-hidden="true">{m.settings_hours_to()}</span>
                  <Field.Root invalid={!!fe[day]} disabled={ro} class="w-32 shrink-0">
                    <Field.Label class="sr-only">{m.settings_hours_day_closes({ day: dayName(day) })}</Field.Label>
                    <TimeInput bind:value={() => h.close, (v) => setDay(day, { close: v })} disabled={ro} />
                  </Field.Root>
                </div>
                {#if fe[day]}<p class="text-sm font-medium text-destructive" role="alert">{fe[day]}</p>{/if}
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </SettingsBlock>

  <SettingsBlock id="rider" title={m.settings_delivery_rider()} description={m.settings_delivery_rider_desc()}>
    <ul class="flex flex-col divide-y border-y">
      <li class="py-4">
        <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_delivery_live()}</Field.Label>
            <Field.Description>{m.settings_delivery_live_desc()}</Field.Description>
          </div>
          <Switch bind:checked={d.liveLocation} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
      <li class="py-4">
        <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_delivery_sms()}</Field.Label>
            <Field.Description>{m.settings_delivery_sms_desc()}</Field.Description>
          </div>
          <Switch bind:checked={d.riderSms} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
    </ul>
    {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
