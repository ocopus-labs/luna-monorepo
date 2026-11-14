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
  import {
    Alert,
    Button,
    ConfirmDialog,
    ErrorState,
    FormFooter,
    FormSkeleton,
    Icon,
    Input,
    MoneyInput,
    PageEmpty,
    PageHeader,
    RadioGroup,
    SettingRow,
    SettingsGroup,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { beforeNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import { track } from '$lib/analytics/gate';
  import { settingsArea } from '$lib/analytics/events';
  import { publicEnv } from '$lib/env';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    LOYALTY_RETURN_WARN_PCT,
    loyaltyReturnHigh,
    loyaltyReturnPct,
  } from '@ocopus/domain/browser';

  /**
   * Settings › Loyalty (PRD 16 §5.12, SET-FR-49..52): the programme rules,
   * validated as the server does, and paying with points at the till (the
   * redemption caps, customers-brief §2.4). Tiers and promotions are managed
   * in the Loyalty area (D8).
   *
   * UI-4e (Settings form, like Settings › Inventory): a "What happens" box
   * that says the saved rules in sentences, label/description rows on
   * `SettingsGroup` / `SettingRow`, every rule under the programme switch
   * disabled while it is off (they used to look live), read-only roles see
   * the same rows disabled, and one sticky `FormFooter` with the changes in
   * words and the leave guard.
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

  /** CQ-26 (CE-13): points per unit × the value of a point, in percent. */
  const returnPct = $derived(
    form.draft
      ? loyaltyReturnPct(Number(form.draft.pointsPerUnit), Number(form.draft.redemptionRate))
      : null,
  );
  const formatPct = (pct: number) => pct.toLocaleString('en-IN', { maximumFractionDigits: 2 });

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

  // ── Unsaved changes, in words (FormFooter) ────────────────────────────
  const changes = $derived.by(() => {
    const d = form.draft;
    const b = form.baseline;
    if (!d || !b) return 0;
    return (Object.keys(d) as (keyof Draft)[]).filter((k) => d[k] !== b[k]).length;
  });
  const conflict = $derived(forms.conflicts.length > 0);
  async function save() {
    if (await forms.saveAll()) {
      toast.success(m.settings_saved_toast());
      track('settings_saved', { area: settingsArea(page.route.id) });
    }
  }

  // Leaving with unsaved rules asks first; staying is the safe choice (D12).
  let leaving = $state(false);
  let target = $state<string | null>(null);
  let bypass = false;
  beforeNavigate((navigation) => {
    if (bypass || !forms.anyDirty || forms.saving) return;
    if (navigation.type === 'leave') {
      navigation.cancel();
      return;
    }
    if (navigation.to?.url) {
      navigation.cancel();
      target = navigation.to.url.pathname + navigation.to.url.search;
      leaving = true;
    }
  });
  async function discardAndLeave() {
    forms.discardAll();
    leaving = false;
    if (target) {
      bypass = true;
      await goto(target);
      bypass = false;
    }
  }

  const disabled = $derived(!form.editable);
  /** The programme is off: every rule under it waits (disabled, kept). */
  const off = $derived(!form.draft?.enabled);

  // ── "What happens": the saved rules as plain sentences ────────────────
  const summary = $derived.by(() => {
    const s = form.baseline;
    if (!s) return [];
    if (!s.enabled) return [m.mkt_u4_loyalty_sum_off()];
    const ppu = Number(s.pointsPerUnit);
    const rate = Number(s.redemptionRate);
    const lines: string[] = [];
    if (Number.isFinite(ppu) && Number.isFinite(rate)) {
      const points = Math.floor(500 * ppu);
      lines.push(
        m.loyalty_set_example({
          amount: formatMoney('500', ws.currency),
          points: points.toLocaleString('en-IN'),
          worth: formatMoney((points * rate).toFixed(2), ws.currency),
        }),
      );
    }
    lines.push(
      s.expiry === 'never'
        ? m.mkt_u4_loyalty_sum_never()
        : m.mkt_u4_loyalty_sum_expire({ days: s.expiryDays }),
    );
    lines.push(
      s.redeemEnabled
        ? m.mkt_u4_loyalty_sum_redeem({ pct: s.maxPctOfBill, min: s.minimumRedemption })
        : m.mkt_u4_loyalty_sum_no_redeem(),
    );
    return lines;
  });
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_loyalty(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader title={m.loyalty_title()} description={m.loyalty_set_lead()}>
    {#snippet actions()}
      <Button variant="outline" href="{ws.tenant}/loyalty">{m.loyalty_open_loyalty()}</Button>
    {/snippet}
  </PageHeader>

  {#if programme.error instanceof ApiError && programme.error.code === 'FEATURE_DISABLED'}
    <PageEmpty
      kind="locked"
      level={2}
      icon="loyalty"
      title={m.loyalty_off_title()}
      description={m.loyalty_set_off_body()}
      action={ws.access.sections.features.read
        ? { label: m.settings_layout_open_features(), href: `${ws.base}/features` }
        : null}
    />
  {:else if programme.isError}
    <ErrorState
      message={toPresentedError(programme.error).message}
      onRetry={() => programme.refetch()}
      retrying={programme.isFetching}
    />
  {:else if !form.loaded || !form.draft}
    <FormSkeleton rows={8} toggles />
  {:else}
    {@const d = form.draft}
    {#if ws.access.graceReadOnly}
      <Alert tone="warning" title={m.loyalty_extras_ro_title()}>
        {m.loyalty_extras_ro_body()}
      </Alert>
    {:else if disabled}
      <p class="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon name="eye" size={16} />{m.settings_managers_plus()}
      </p>
    {/if}
    <ConflictAlert {form} />

    <section
      aria-labelledby="loyalty-summary"
      class="rounded-2xl border bg-card px-5 py-4"
      data-testid="loyalty-summary"
    >
      <h2 id="loyalty-summary" class="text-sm font-semibold text-foreground">
        {m.mkt_u4_loyalty_sum_title({ business: ws.name })}
      </h2>
      <ul class="mt-3 flex flex-col gap-2 text-[0.8125rem] leading-5 text-foreground">
        {#each summary as line, i (i)}
          <li class="flex items-start gap-2">
            <Icon
              name={form.baseline?.enabled ? 'check-circle' : 'info'}
              size={16}
              class="mt-0.5 shrink-0 {form.baseline?.enabled
                ? 'text-success'
                : 'text-muted-foreground'}"
            />
            <span class="text-pretty">{line}</span>
          </li>
        {/each}
      </ul>
    </section>

    <div class="flex flex-col gap-8">
      <SettingsGroup
        id="programme"
        title={m.loyalty_programme_block()}
        description={m.loyalty_programme_block_desc()}
      >
        <SettingRow
          label={m.loyalty_programme()}
          description={d.enabled ? m.loyalty_programme_on() : m.loyalty_programme_off()}
          {disabled}
        >
          {#snippet control()}
            <Switch
              {disabled}
              bind:checked={() => d.enabled, (v) => (form.draft = { ...d, enabled: v })}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          indent
          label={m.loyalty_points_per_spent({ amount: formatMoney('1', ws.currency) })}
          disabled={disabled || off}
          error={errors.pointsPerUnit}
        >
          {#snippet control()}
            <Input
              bind:value={form.draft!.pointsPerUnit}
              inputmode="decimal"
              class="w-24 text-right tabular-nums"
              disabled={disabled || off}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          indent
          label={m.loyalty_point_value()}
          disabled={disabled || off}
          error={errors.redemptionRate}
        >
          {#snippet control()}
            <MoneyInput
              bind:value={form.draft!.redemptionRate}
              currency={ws.currency}
              class="w-32"
              disabled={disabled || off}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          indent
          label={m.loyalty_min_points_redeem()}
          disabled={disabled || off}
          error={errors.minimumRedemption}
        >
          {#snippet control()}
            <Input
              bind:value={form.draft!.minimumRedemption}
              inputmode="numeric"
              class="w-24 text-right tabular-nums"
              disabled={disabled || off}
            />
          {/snippet}
        </SettingRow>
        {#snippet footnote()}
          {#if example && !off}<span data-testid="loyalty-example">{example}</span>{/if}
          {#if returnPct !== null && !off}
            <!-- CQ-26 (CE-13): the effective share back, and a warning above 5%. -->
            <span class="block" data-testid="loyalty-return">
              {m.loyalty_set_return({ pct: formatPct(returnPct) })}
            </span>
            {#if loyaltyReturnHigh(returnPct)}
              <div class="mt-2" data-testid="loyalty-return-high">
                <Alert tone="warning">
                  {m.loyalty_set_return_high({
                    pct: formatPct(returnPct),
                    max: LOYALTY_RETURN_WARN_PCT,
                  })}
                </Alert>
              </div>
            {/if}
          {/if}
        {/snippet}
      </SettingsGroup>

      <SettingsGroup
        id="expiry"
        title={m.loyalty_expiry_block()}
        description={m.loyalty_expiry_block_desc()}
      >
        <SettingRow layout="stacked" label={m.loyalty_when_expire()} disabled={disabled || off}>
          {#snippet control()}
            <RadioGroup
              options={expiryOptions}
              disabled={disabled || off}
              bind:value={
                () => d.expiry, (v) => (form.draft = { ...d, expiry: v as Draft['expiry'] })
              }
            />
          {/snippet}
        </SettingRow>
        {#if d.expiry === 'days'}
          <SettingRow
            indent
            label={m.loyalty_days_until_expire()}
            disabled={disabled || off}
            error={errors.expiryDays}
          >
            {#snippet control()}
              <Input
                bind:value={form.draft!.expiryDays}
                inputmode="numeric"
                class="w-24 text-right tabular-nums"
                disabled={disabled || off}
              />
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>

      <SettingsGroup
        id="redemption"
        title={m.loyalty_paying_block()}
        description={m.loyalty_paying_block_desc()}
      >
        <SettingRow
          label={m.loyalty_let_pay()}
          description={off
            ? m.mkt_u4_loyalty_waits_programme()
            : d.redeemEnabled
              ? m.loyalty_let_pay_on()
              : m.loyalty_let_pay_off()}
          disabled={disabled || off}
        >
          {#snippet control()}
            <Switch
              disabled={disabled || off}
              bind:checked={
                () => d.redeemEnabled && !off, (v) => (form.draft = { ...d, redeemEnabled: v })
              }
            />
          {/snippet}
        </SettingRow>
        {#if d.redeemEnabled && !off}
          <SettingRow indent label={m.loyalty_max_pct()} {disabled} error={errors.maxPctOfBill}>
            {#snippet control()}
              <span class="flex items-center gap-2">
                <Input
                  bind:value={form.draft!.maxPctOfBill}
                  inputmode="numeric"
                  class="w-20 text-right tabular-nums"
                  {disabled}
                />
                <span class="text-sm text-muted-foreground">%</span>
              </span>
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            label={m.loyalty_once_day()}
            description={m.loyalty_once_day_desc()}
            {disabled}
          >
            {#snippet control()}
              <Switch
                {disabled}
                bind:checked={() => d.oncePerDay, (v) => (form.draft = { ...d, oncePerDay: v })}
              />
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>

      <SettingsGroup
        id="guest-pages"
        title={m.loyalty_guest_block()}
        description={m.loyalty_guest_block_desc()}
      >
        <SettingRow
          label={m.loyalty_show_guest()}
          description={off
            ? m.mkt_u4_loyalty_waits_programme()
            : d.showOnGuestPages
              ? m.loyalty_show_guest_on()
              : m.loyalty_show_guest_off()}
          disabled={disabled || off}
        >
          {#snippet control()}
            <Switch
              disabled={disabled || off}
              bind:checked={
                () => d.showOnGuestPages && !off,
                (v) => (form.draft = { ...d, showOnGuestPages: v })
              }
              data-testid="loyalty-show-guest"
            />
          {/snippet}
        </SettingRow>
      </SettingsGroup>
    </div>

    {#if form.editable}
      <FormFooter
        changes={conflict ? 0 : changes}
        saving={forms.saving}
        error={form.failure ??
          (Object.keys(errors).length && form.tried ? m.settings_save_unsaved() : null)}
        onSave={() => void save()}
        onDiscard={() => forms.discardAll()}
      />
    {/if}
  {/if}
</div>

<ConfirmDialog
  bind:open={leaving}
  title={m.settings_leave_title()}
  description={m.settings_leave_body()}
  cancelLabel={m.settings_leave_stay()}
  confirmLabel={m.settings_leave_discard()}
  tone="destructive"
  onConfirm={discardAndLeave}
  onCancel={() => (target = null)}
/>
