<script lang="ts">
  import {
    ApiError,
    fetchLoyaltyProgramme,
    formatMoney,
    saveLoyaltyProgramme,
    settingsKeys,
    toPresentedError,
    type LoyaltyProgramme,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, Field, Input, MoneyInput, RadioGroup, Switch } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ReadOnlyRow from '$lib/settings/ReadOnlyRow.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Settings › Loyalty (PRD 16 §5.12, SET-FR-49..52): the programme rules,
   * validated as the server does, and paying with points at the till (the
   * redemption caps, customers-brief §2.4). Tiers and promotions are managed
   * in the Loyalty area (D8).
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const programme = createQuery(() => ({
    queryKey: settingsKeys.loyalty(ws.businessId),
    queryFn: () => fetchLoyaltyProgramme(ws.client, ws.businessId),
    staleTime: 0,
  }));

  interface Draft {
    enabled: boolean;
    pointsPerUnit: string;
    redemptionRate: string;
    minimumRedemption: string;
    expiry: 'never' | 'days';
    expiryDays: string;
    redeemEnabled: boolean;
    maxPctOfBill: string;
    oncePerDay: boolean;
    showOnGuestPages: boolean;
  }

  const toDraft = (p: LoyaltyProgramme): Draft => ({
    enabled: p.enabled,
    pointsPerUnit: String(p.pointsPerUnit),
    redemptionRate: p.redemptionRate.toFixed(2),
    minimumRedemption: String(p.minimumRedemption),
    expiry: p.pointsExpiryDays === null ? 'never' : 'days',
    expiryDays: p.pointsExpiryDays === null ? '365' : String(p.pointsExpiryDays),
    redeemEnabled: p.redemption.enabled,
    maxPctOfBill: String(p.redemption.maxPctOfBill),
    oncePerDay: p.redemption.oncePerDay,
    showOnGuestPages: p.showOnGuestPages,
  });

  const DEC4 = /^\d+(\.\d{1,4})?$/;
  const DEC2 = /^\d+(\.\d{1,2})?$/;
  const INT = /^\d+$/;

  const editable = $derived(ws.access.sections.loyalty.write && !ws.access.graceReadOnly);

  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: m.loyalty_programme,
      seed: () => (programme.data ? toDraft(programme.data) : null),
      editable: () => editable,
      validate: (d) => {
        const e: Record<string, string> = {};
        const ppu = d.pointsPerUnit.trim();
        if (!DEC4.test(ppu) || Number(ppu) > 10000) e.pointsPerUnit = m.loyalty_set_err_ppu();
        if (!DEC2.test(d.redemptionRate.trim()) || Number(d.redemptionRate) > 100)
          e.redemptionRate = m.loyalty_set_err_rate();
        if (
          !INT.test(d.minimumRedemption.trim()) ||
          Number(d.minimumRedemption) < 1 ||
          Number(d.minimumRedemption) > 1_000_000
        )
          e.minimumRedemption = m.loyalty_set_err_min();
        if (d.expiry === 'days') {
          const n = Number(d.expiryDays.trim());
          if (!INT.test(d.expiryDays.trim()) || n < 1 || n > 3650)
            e.expiryDays = m.loyalty_set_err_days();
        }
        const pct = Number(d.maxPctOfBill.trim());
        if (!INT.test(d.maxPctOfBill.trim()) || pct < 1 || pct > 100)
          e.maxPctOfBill = m.loyalty_set_err_pct();
        return e;
      },
      save: async (d) => {
        const saved = await saveLoyaltyProgramme(ws.client, ws.businessId, {
          enabled: d.enabled,
          pointsPerUnit: Number(d.pointsPerUnit),
          redemptionRate: Number(d.redemptionRate),
          minimumRedemption: Number(d.minimumRedemption),
          pointsExpiryDays: d.expiry === 'never' ? null : Number(d.expiryDays),
          redemption: {
            enabled: d.redeemEnabled,
            maxPctOfBill: Number(d.maxPctOfBill),
            oncePerDay: d.oncePerDay,
          },
          showOnGuestPages: d.showOnGuestPages,
          expectedVersion: programme.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(settingsKeys.loyalty(ws.businessId), saved);
        return toDraft(saved);
      },
      refetch: () => programme.refetch(),
    }),
  );
  const errors = $derived(form.visibleErrors);

  const example = $derived.by(() => {
    const d = form.draft;
    if (!d) return null;
    const ppu = Number(d.pointsPerUnit);
    const rate = Number(d.redemptionRate);
    if (!Number.isFinite(ppu) || !Number.isFinite(rate)) return null;
    const points = Math.floor(500 * ppu);
    return m.loyalty_set_example({
      amount: formatMoney('500', ws.currency),
      points: points.toLocaleString('en-IN'),
      worth: formatMoney((points * rate).toFixed(2), ws.currency),
    });
  });

  const expiryOptions = $derived([
    { value: 'never', label: m.loyalty_never(), description: m.loyalty_never_desc() },
    {
      value: 'days',
      label: m.loyalty_after_days_opt(),
      description: m.loyalty_after_days_desc(),
    },
  ]);
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_loyalty(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.loyalty_title()} lead={m.loyalty_set_lead()} />

{#if programme.error instanceof ApiError && programme.error.code === 'FEATURE_DISABLED'}
  <StateNotice
    icon="lock"
    title={m.loyalty_off_title()}
    body={m.loyalty_set_off_body()}
    href={ws.access.sections.features.read ? `${ws.base}/features` : null}
    action={m.loyalty_open_features()}
  />
{:else if programme.isError}
  <SectionError
    what={m.loyalty_noun_programme()}
    message={toPresentedError(programme.error).message}
    onRetry={() => programme.refetch()}
    retrying={programme.isFetching}
  />
{:else}
  {#if ws.access.graceReadOnly}
    <Alert tone="warning" title={m.loyalty_extras_ro_title()} class="mb-6">
      {m.loyalty_extras_ro_body()}
    </Alert>
  {/if}

  <SettingsBlock
    id="programme"
    title={m.loyalty_programme_block()}
    description={m.loyalty_programme_block_desc()}
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={4} />
    {:else if !form.editable}
      {@const d = form.draft}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label={m.loyalty_programme_block()}
          value={d.enabled ? m.loyalty_on() : m.loyalty_off()}
        />
        <ReadOnlyRow
          label={m.loyalty_points_per({ amount: formatMoney('1', ws.currency) })}
          value={d.pointsPerUnit}
        />
        <ReadOnlyRow
          label={m.loyalty_point_value()}
          value={formatMoney(d.redemptionRate, ws.currency)}
        />
        <ReadOnlyRow
          label={m.loyalty_min_redeem()}
          value={m.loyalty_n_points({ count: d.minimumRedemption })}
        />
        <ReadOnlyRow
          label={m.loyalty_expiry()}
          value={d.expiry === 'never'
            ? m.loyalty_never()
            : m.loyalty_after_n_days({ days: d.expiryDays })}
        />
        <ReadOnlyRow
          label={m.loyalty_pay_with_points()}
          value={d.redeemEnabled
            ? d.oncePerDay
              ? m.loyalty_pay_on_daily({ pct: d.maxPctOfBill })
              : m.loyalty_pay_on({ pct: d.maxPctOfBill })
            : m.loyalty_off()}
        />
        <ReadOnlyRow
          label={m.loyalty_show_guest()}
          value={d.showOnGuestPages ? m.loyalty_on() : m.loyalty_off()}
        />
      </div>
      {#if !ws.access.graceReadOnly}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    {:else}
      {@const d = form.draft}
      <ConflictAlert {form} />
      <Field.Root
        orientation="horizontal"
        class="flex-nowrap items-start justify-between gap-6 border-b pb-4"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label class="text-sm font-medium text-foreground"
            >{m.loyalty_programme()}</Field.Label
          >
          <Field.Description>
            {d.enabled ? m.loyalty_programme_on() : m.loyalty_programme_off()}
          </Field.Description>
        </div>
        <Switch
          bind:checked={() => d.enabled, (v) => (form.draft = { ...d, enabled: v })}
          class="mt-0.5"
        />
      </Field.Root>

      <div class="grid gap-5 sm:grid-cols-3">
        <Field.Root invalid={!!errors.pointsPerUnit}>
          <Field.Label
            >{m.loyalty_points_per_spent({ amount: formatMoney('1', ws.currency) })}</Field.Label
          >
          <Input bind:value={form.draft.pointsPerUnit} inputmode="decimal" />
          <Field.Error message={errors.pointsPerUnit} />
        </Field.Root>
        <Field.Root invalid={!!errors.redemptionRate}>
          <Field.Label>{m.loyalty_point_value()}</Field.Label>
          <MoneyInput bind:value={form.draft.redemptionRate} currency={ws.currency} />
          <Field.Error message={errors.redemptionRate} />
        </Field.Root>
        <Field.Root invalid={!!errors.minimumRedemption}>
          <Field.Label>{m.loyalty_min_points_redeem()}</Field.Label>
          <Input bind:value={form.draft.minimumRedemption} inputmode="numeric" />
          <Field.Error message={errors.minimumRedemption} />
        </Field.Root>
      </div>
      {#if example}
        <p class="text-sm leading-6 text-muted-foreground" data-testid="loyalty-example">
          {example}
        </p>
      {/if}
    {/if}
  </SettingsBlock>

  {#if form.loaded && form.draft && form.editable}
    {@const d = form.draft}
    <SettingsBlock
      id="expiry"
      title={m.loyalty_expiry_block()}
      description={m.loyalty_expiry_block_desc()}
    >
      <Field.Root>
        <Field.Label class="sr-only">{m.loyalty_when_expire()}</Field.Label>
        <RadioGroup
          options={expiryOptions}
          bind:value={() => d.expiry, (v) => (form.draft = { ...d, expiry: v as Draft['expiry'] })}
        />
      </Field.Root>
      {#if d.expiry === 'days'}
        <Field.Root invalid={!!errors.expiryDays} class="max-w-48">
          <Field.Label>{m.loyalty_days_until_expire()}</Field.Label>
          <Input bind:value={form.draft.expiryDays} inputmode="numeric" />
          <Field.Error message={errors.expiryDays} />
        </Field.Root>
      {/if}
    </SettingsBlock>

    <SettingsBlock
      id="redemption"
      title={m.loyalty_paying_block()}
      description={m.loyalty_paying_block_desc()}
    >
      <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label class="text-sm font-medium text-foreground"
            >{m.loyalty_let_pay()}</Field.Label
          >
          <Field.Description>
            {d.redeemEnabled ? m.loyalty_let_pay_on() : m.loyalty_let_pay_off()}
          </Field.Description>
        </div>
        <Switch
          bind:checked={() => d.redeemEnabled, (v) => (form.draft = { ...d, redeemEnabled: v })}
          class="mt-0.5"
        />
      </Field.Root>
      {#if d.redeemEnabled}
        <div class="flex flex-col gap-5 border-t pt-4">
          <Field.Root invalid={!!errors.maxPctOfBill} class="max-w-48">
            <Field.Label>{m.loyalty_max_pct()}</Field.Label>
            <div class="flex items-center gap-2">
              <Input
                bind:value={form.draft.maxPctOfBill}
                inputmode="numeric"
                class="tabular-nums"
              />
              <span class="text-sm text-muted-foreground">%</span>
            </div>
            <Field.Error message={errors.maxPctOfBill} />
          </Field.Root>
          <Field.Root
            orientation="horizontal"
            class="flex-nowrap items-start justify-between gap-6"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label class="text-sm font-medium text-foreground"
                >{m.loyalty_once_day()}</Field.Label
              >
              <Field.Description>
                {m.loyalty_once_day_desc()}
              </Field.Description>
            </div>
            <Switch
              bind:checked={() => d.oncePerDay, (v) => (form.draft = { ...d, oncePerDay: v })}
              class="mt-0.5"
            />
          </Field.Root>
        </div>
      {/if}
    </SettingsBlock>

    <SettingsBlock
      id="guest-pages"
      title={m.loyalty_guest_block()}
      description={m.loyalty_guest_block_desc()}
    >
      <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label class="text-sm font-medium text-foreground"
            >{m.loyalty_show_guest()}</Field.Label
          >
          <Field.Description>
            {d.showOnGuestPages ? m.loyalty_show_guest_on() : m.loyalty_show_guest_off()}
          </Field.Description>
        </div>
        <Switch
          bind:checked={
            () => d.showOnGuestPages, (v) => (form.draft = { ...d, showOnGuestPages: v })
          }
          class="mt-0.5"
          data-testid="loyalty-show-guest"
        />
      </Field.Root>
    </SettingsBlock>
  {/if}

  <div class="mt-6 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
    <span>{m.loyalty_in_loyalty()}</span>
    <Button variant="link" href="{ws.tenant}/loyalty" class="h-auto min-h-11 px-0"
      >{m.loyalty_open_loyalty()}</Button
    >
  </div>

  <SaveBar {forms} />
{/if}
