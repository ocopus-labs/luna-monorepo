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
  });

  const DEC4 = /^\d+(\.\d{1,4})?$/;
  const DEC2 = /^\d+(\.\d{1,2})?$/;
  const INT = /^\d+$/;

  const editable = $derived(ws.access.sections.loyalty.write && !ws.access.graceReadOnly);

  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: 'Loyalty programme',
      seed: () => (programme.data ? toDraft(programme.data) : null),
      editable: () => editable,
      validate: (d) => {
        const e: Record<string, string> = {};
        const ppu = d.pointsPerUnit.trim();
        if (!DEC4.test(ppu) || Number(ppu) > 10000)
          e.pointsPerUnit = 'Enter 0 to 10,000, with up to 4 decimals.';
        if (!DEC2.test(d.redemptionRate.trim()) || Number(d.redemptionRate) > 100)
          e.redemptionRate = 'Enter an amount from 0 to 100.';
        if (
          !INT.test(d.minimumRedemption.trim()) ||
          Number(d.minimumRedemption) < 1 ||
          Number(d.minimumRedemption) > 1_000_000
        )
          e.minimumRedemption = 'Enter a whole number from 1 to 1,000,000.';
        if (d.expiry === 'days') {
          const n = Number(d.expiryDays.trim());
          if (!INT.test(d.expiryDays.trim()) || n < 1 || n > 3650)
            e.expiryDays = 'Enter 1 to 3650 days.';
        }
        const pct = Number(d.maxPctOfBill.trim());
        if (!INT.test(d.maxPctOfBill.trim()) || pct < 1 || pct > 100)
          e.maxPctOfBill = 'Enter a whole percentage from 1 to 100.';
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
    return `Spend ${formatMoney('500', ws.currency)} and earn ${points.toLocaleString('en-IN')} points, worth ${formatMoney((points * rate).toFixed(2), ws.currency)} when redeemed.`;
  });

  const expiryOptions = [
    { value: 'never', label: 'Never', description: 'Points stay until they are spent.' },
    {
      value: 'days',
      label: 'After a number of days',
      description: 'Counted from the day they were earned.',
    },
  ];
</script>

<svelte:head><title>Loyalty · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader title="Loyalty" lead="How customers earn points and what the points are worth." />

{#if programme.error instanceof ApiError && programme.error.code === 'FEATURE_DISABLED'}
  <StateNotice
    icon="lock"
    title="Loyalty is turned off"
    body="Turn on Loyalty in Features to set up the programme."
    href={ws.access.sections.features.read ? `${ws.base}/features` : null}
    action="Open Features"
  />
{:else if programme.isError}
  <SectionError
    what="the loyalty programme"
    message={toPresentedError(programme.error).message}
    onRetry={() => programme.refetch()}
    retrying={programme.isFetching}
  />
{:else}
  {#if ws.access.graceReadOnly}
    <Alert tone="warning" title="Extras are read-only" class="mb-6">
      Extras are read-only during the plan grace period. Loyalty keeps running; changes wait until
      the plan is upgraded.
    </Alert>
  {/if}

  <SettingsBlock
    id="programme"
    title="Programme"
    description="Points are earned on the subtotal after discounts, reversed if the order is cancelled and reversed pro rata on refunds."
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={4} />
    {:else if !form.editable}
      {@const d = form.draft}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label="Programme" value={d.enabled ? 'On' : 'Off'} />
        <ReadOnlyRow label="Points per {formatMoney('1', ws.currency)}" value={d.pointsPerUnit} />
        <ReadOnlyRow
          label="Value of one point"
          value={formatMoney(d.redemptionRate, ws.currency)}
        />
        <ReadOnlyRow label="Minimum to redeem" value="{d.minimumRedemption} points" />
        <ReadOnlyRow
          label="Expiry"
          value={d.expiry === 'never' ? 'Never' : `After ${d.expiryDays} days`}
        />
        <ReadOnlyRow
          label="Pay with points"
          value={d.redeemEnabled
            ? `On · up to ${d.maxPctOfBill} % of the bill${d.oncePerDay ? ' · once a day' : ''}`
            : 'Off'}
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
          <Field.Label class="text-sm font-medium text-foreground">Loyalty programme</Field.Label>
          <Field.Description>
            {d.enabled
              ? 'On. Customers earn points on every paid order.'
              : 'Off. No points are earned or redeemed.'}
          </Field.Description>
        </div>
        <Switch
          bind:checked={() => d.enabled, (v) => (form.draft = { ...d, enabled: v })}
          class="mt-0.5"
        />
      </Field.Root>

      <div class="grid gap-5 sm:grid-cols-3">
        <Field.Root invalid={!!errors.pointsPerUnit}>
          <Field.Label>Points per {formatMoney('1', ws.currency)} spent</Field.Label>
          <Input bind:value={form.draft.pointsPerUnit} inputmode="decimal" />
          <Field.Error message={errors.pointsPerUnit} />
        </Field.Root>
        <Field.Root invalid={!!errors.redemptionRate}>
          <Field.Label>Value of one point</Field.Label>
          <MoneyInput bind:value={form.draft.redemptionRate} currency={ws.currency} />
          <Field.Error message={errors.redemptionRate} />
        </Field.Root>
        <Field.Root invalid={!!errors.minimumRedemption}>
          <Field.Label>Minimum points to redeem</Field.Label>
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
      title="Points expiry"
      description="Points expire oldest first, checked nightly; balances never go negative."
    >
      <Field.Root>
        <Field.Label class="sr-only">When points expire</Field.Label>
        <RadioGroup
          options={expiryOptions}
          bind:value={() => d.expiry, (v) => (form.draft = { ...d, expiry: v as Draft['expiry'] })}
        />
      </Field.Root>
      {#if d.expiry === 'days'}
        <Field.Root invalid={!!errors.expiryDays} class="max-w-48">
          <Field.Label>Days until points expire</Field.Label>
          <Input bind:value={form.draft.expiryDays} inputmode="numeric" />
          <Field.Error message={errors.expiryDays} />
        </Field.Root>
      {/if}
    </SettingsBlock>

    <SettingsBlock
      id="redemption"
      title="Paying with points"
      description="Customers can spend points on a bill at the till. The caps apply to the bill after discounts."
    >
      <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label class="text-sm font-medium text-foreground"
            >Let customers pay with points</Field.Label
          >
          <Field.Description>
            {d.redeemEnabled
              ? 'On. Staff can redeem points on a bill.'
              : 'Off. Points are earned and tiers move, but nothing is redeemed.'}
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
            <Field.Label>Most of a bill points can pay</Field.Label>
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
              <Field.Label class="text-sm font-medium text-foreground">Once a day</Field.Label>
              <Field.Description>
                One redemption per customer per day, in the business’s time zone.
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
  {/if}

  <div class="mt-6 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
    <span>Tiers, promotions and the programme’s figures are in Loyalty.</span>
    <Button variant="link" href="{ws.tenant}/loyalty" class="h-auto min-h-11 px-0"
      >Open Loyalty</Button
    >
  </div>

  <SaveBar {forms} />
{/if}
