<script lang="ts">
  import {
    ApiError,
    fetchInventorySettings,
    inventoryKeys,
    saveInventorySettings,
    type InventorySettingsView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { beforeNavigate, goto } from '$app/navigation';
  import {
    TOLERANCE_DEFAULTS,
    TOLERANCE_GROUPS,
    type ToleranceGroup,
    canOverrideReceiptCost,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { toleranceGroupLabel } from '$lib/inventory/labels';
  import {
    Alert,
    ConfirmDialog,
    ErrorState,
    FormFooter,
    FormSkeleton,
    Icon,
    Input,
    MoneyInput,
    PageEmpty,
    PageHeader,
    Select,
    SettingRow,
    SettingsGroup,
    Switch,
    moneyText,
    toast,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { businessVertical } from '$lib/i18n/vertical';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';

  /**
   * Settings › Inventory (UI-4b, the approved Settings-form reference): a
   * "What happens" box that repeats the saved rules as sentences, then the
   * groups as label/description rows with hairlines (`SettingsGroup`,
   * `SettingRow`) and one sticky `FormFooter`. Restaurant-only rules (food
   * cost, Table QR, weighed receiving, prep yield, tolerance bands) are
   * hidden for other verticals, not relabelled. Readers see the same rows
   * with the controls off. Inventory-brief §2.4, §6.9, §9.2, D5, D11, D13,
   * D24: each automation has its own switch. Sales deduction off is "stock
   * book" mode; availability is per channel; the low-portion threshold and
   * food-cost target feed the catalog and POS. Counts: approval outside
   * tolerance, blind counts for staff, the variance target and the owner
   * alert; and the tolerance band per group (an item's own override wins).
   * Saved with the section version (409 SETTINGS_CONFLICT) and audited.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const settings = createQuery(() => ({
    queryKey: inventoryKeys.settings(ws.businessId),
    queryFn: () => fetchInventorySettings(ws.client, ws.businessId),
    staleTime: 0,
  }));

  interface Draft {
    deductFromSales: boolean;
    pos: string;
    qr: string;
    online: string;
    lowPortionThreshold: string;
    foodCostTargetPct: string;
    requireApprovalOutsideTolerance: boolean;
    blindCountsForStaff: boolean;
    varianceTargetPct: string;
    ownerNotifyValue: string;
    receivingToleranceEnforced: boolean;
    receivingTolerancePct: string;
    receivingOverMaxPct: string;
    prepYieldTolerancePct: string;
    poApprovalThreshold: string;
    receiptCostTolerancePct: string;
    billQtyTolerancePct: string;
    billPriceTolerancePct: string;
    countApprovalThreshold: string;
    transferInvoiceValuation: 'wac' | 'cost_plus_10';
    tolerances: Record<ToleranceGroup, { pct: string; absBase: string }>;
  }
  const toDraft = (s: InventorySettingsView): Draft => ({
    deductFromSales: s.deductFromSales,
    pos: s.availability.pos,
    qr: s.availability.qr,
    online: s.availability.online,
    lowPortionThreshold: String(s.lowPortionThreshold),
    foodCostTargetPct: String(s.foodCostTargetPct),
    requireApprovalOutsideTolerance: s.requireApprovalOutsideTolerance,
    blindCountsForStaff: s.blindCountsForStaff,
    varianceTargetPct: String(s.varianceTargetPct),
    ownerNotifyValue: String(s.ownerNotifyValue),
    receivingToleranceEnforced: s.receivingToleranceEnforced,
    receivingTolerancePct: String(s.receivingTolerancePct),
    receivingOverMaxPct: String(s.receivingOverMaxPct),
    prepYieldTolerancePct: String(s.prepYieldTolerancePct),
    poApprovalThreshold: String(s.poApprovalThreshold ?? 0),
    receiptCostTolerancePct: String(s.receiptCostTolerancePct ?? 2),
    billQtyTolerancePct: String(s.billQtyTolerancePct ?? 0),
    billPriceTolerancePct: String(s.billPriceTolerancePct ?? 2),
    countApprovalThreshold: String(s.countApprovalThreshold ?? 0),
    transferInvoiceValuation: s.transferInvoiceValuation ?? 'wac',
    tolerances: Object.fromEntries(
      TOLERANCE_GROUPS.map((g) => {
        const own = s.tolerances[g];
        return [
          g,
          own
            ? { pct: String(own.pct), absBase: String(own.absBase) }
            : { pct: TOLERANCE_DEFAULTS[g].pct, absBase: TOLERANCE_DEFAULTS[g].absBase },
        ];
      }),
    ) as Draft['tolerances'],
  });
  const DEC = /^\d+(\.\d{1,3})?$/;
  /** A group equal to the §9.2 default is sent as null (back to default). */
  const isDefault = (g: ToleranceGroup, t: { pct: string; absBase: string }) =>
    Number(t.pct) === Number(TOLERANCE_DEFAULTS[g].pct) &&
    Number(t.absBase) === Number(TOLERANCE_DEFAULTS[g].absBase);

  const INT = /^\d+$/;
  const editable = $derived(ws.access.sections.inventory.write && !ws.access.graceReadOnly);
  /** RX-04: the approval threshold and receipt tolerance are the owner's (the API refuses others). */
  const ownerControls = $derived(canOverrideReceiptCost(ws.role));
  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: m.inv_title,
      seed: () => (settings.data ? toDraft(settings.data) : null),
      editable: () => editable,
      validate: (d) => {
        const e: Record<string, string> = {};
        const low = d.lowPortionThreshold.trim();
        if (!INT.test(low) || Number(low) > 1000) e.lowPortionThreshold = m.inv_settings_err_low();
        const fc = d.foodCostTargetPct.trim();
        if (!INT.test(fc) || Number(fc) < 1 || Number(fc) > 100)
          e.foodCostTargetPct = m.inv_err_1_to_100();
        const vt = d.varianceTargetPct.trim();
        if (!/^\d+(\.\d)?$/.test(vt) || Number(vt) < 0.1 || Number(vt) > 100)
          e.varianceTargetPct = m.inv_settings_err_variance();
        const on = d.ownerNotifyValue.trim();
        if (!/^\d+(\.\d{1,2})?$/.test(on) || Number(on) > 10_000_000)
          e.ownerNotifyValue = m.inv_settings_err_notify();
        const pct = (v: string, max: number) => /^\d+(\.\d)?$/.test(v.trim()) && Number(v) <= max;
        if (!pct(d.receivingTolerancePct, 20)) e.receivingTolerancePct = m.inv_settings_err_0_20();
        if (!pct(d.receivingOverMaxPct, 100)) e.receivingOverMaxPct = m.inv_err_0_to_100();
        if (!pct(d.prepYieldTolerancePct, 50)) e.prepYieldTolerancePct = m.inv_settings_err_0_50();
        const pa = d.poApprovalThreshold.trim();
        if (!/^\d+$/.test(pa) || Number(pa) > 1_000_000_000)
          e.poApprovalThreshold = m.inv_settings_err_po_approval();
        const ca = d.countApprovalThreshold.trim();
        if (!/^\d+$/.test(ca) || Number(ca) > 1_000_000_000)
          e.countApprovalThreshold = m.inv_settings_err_po_approval();
        const rc = d.receiptCostTolerancePct.trim();
        if (!/^\d+(\.\d{1,2})?$/.test(rc) || Number(rc) > 100)
          e.receiptCostTolerancePct = m.inv_err_0_to_100();
        const bq = d.billQtyTolerancePct.trim();
        if (!/^\d+(\.\d{1,2})?$/.test(bq) || Number(bq) > 20)
          e.billQtyTolerancePct = m.inv_settings_err_bill_qty();
        const bp = d.billPriceTolerancePct.trim();
        if (!/^\d+(\.\d{1,2})?$/.test(bp) || Number(bp) > 100)
          e.billPriceTolerancePct = m.inv_err_0_to_100();
        for (const g of TOLERANCE_GROUPS) {
          const t = d.tolerances[g];
          if (!DEC.test(t.pct.trim()) || Number(t.pct) > 50)
            e[`tol.${g}.pct`] = m.inv_settings_err_tol_pct();
          if (!DEC.test(t.absBase.trim()) || Number(t.absBase) > 100000)
            e[`tol.${g}.abs`] = m.inv_settings_err_tol_abs();
        }
        return e;
      },
      save: async (d) => {
        const saved = await saveInventorySettings(ws.client, ws.businessId, {
          deductFromSales: d.deductFromSales,
          availability: {
            pos: d.pos as 'warn' | 'off',
            qr: d.qr as 'block' | 'warn' | 'off',
            online: d.online as 'block' | 'warn' | 'off',
          },
          lowPortionThreshold: Number(d.lowPortionThreshold),
          foodCostTargetPct: Number(d.foodCostTargetPct),
          requireApprovalOutsideTolerance: d.requireApprovalOutsideTolerance,
          blindCountsForStaff: d.blindCountsForStaff,
          varianceTargetPct: Number(d.varianceTargetPct),
          // Whole rupees: the alert is a round threshold.
          ownerNotifyValue: Math.round(Number(d.ownerNotifyValue)),
          receivingToleranceEnforced: d.receivingToleranceEnforced,
          receivingTolerancePct: Number(d.receivingTolerancePct),
          receivingOverMaxPct: Number(d.receivingOverMaxPct),
          prepYieldTolerancePct: Number(d.prepYieldTolerancePct),
          // Whole rupees; 0 = off.
          poApprovalThreshold: Number(d.poApprovalThreshold),
          receiptCostTolerancePct: Number(d.receiptCostTolerancePct),
          billQtyTolerancePct: Number(d.billQtyTolerancePct),
          billPriceTolerancePct: Number(d.billPriceTolerancePct),
          // RX-12: whole rupees; 0 = off. Owner-only (sent unchanged otherwise).
          countApprovalThreshold: Number(d.countApprovalThreshold),
          // RX-11: owner-only (sent unchanged otherwise).
          transferInvoiceValuation: d.transferInvoiceValuation,
          tolerances: Object.fromEntries(
            TOLERANCE_GROUPS.map((g) => {
              const t = d.tolerances[g];
              return [
                g,
                isDefault(g, t) ? null : { pct: Number(t.pct), absBase: Number(t.absBase) },
              ];
            }),
          ),
          expectedVersion: settings.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(inventoryKeys.settings(ws.businessId), saved);
        void ws.queryClient.invalidateQueries({
          queryKey: inventoryKeys.stockStates(ws.businessId),
        });
        return toDraft(saved);
      },
      refetch: () => settings.refetch(),
    }),
  );
  const errors = $derived(form.visibleErrors);
  const vertical = $derived(businessVertical());
  const kitchen = $derived(vertical === 'restaurant');

  // ── Unsaved changes, in words (FormFooter) ────────────────────────────
  const changes = $derived.by(() => {
    const d = form.draft;
    const b = form.baseline;
    if (!d || !b) return 0;
    let n = 0;
    for (const k of Object.keys(d) as (keyof Draft)[]) {
      if (k === 'tolerances') {
        for (const g of TOLERANCE_GROUPS) {
          if (
            d.tolerances[g].pct !== b.tolerances[g].pct ||
            d.tolerances[g].absBase !== b.tolerances[g].absBase
          )
            n += 1;
        }
      } else if (d[k] !== b[k]) n += 1;
    }
    return n;
  });
  const conflict = $derived(forms.conflicts.length > 0);
  async function save() {
    if (await forms.saveAll()) toast.success(m.settings_saved_toast());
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

  const POS_OPTIONS = $derived([
    { value: 'warn', label: m.inv_settings_pos_warn() },
    { value: 'off', label: m.inv_settings_ignore() },
  ]);
  const CUSTOMER_OPTIONS = $derived([
    { value: 'block', label: m.inv_settings_block() },
    { value: 'warn', label: m.inv_settings_keep_selling() },
    { value: 'off', label: m.inv_settings_ignore() },
  ]);
  // RX-11: the value transfer invoices to another GSTIN are raised at.
  const valuationOptions = $derived([
    { value: 'wac', label: m.inv_settings_transfer_valuation_wac() },
    { value: 'cost_plus_10', label: m.inv_settings_transfer_valuation_cost_plus_10() },
  ]);
  const money = (v: string) => moneyText(v, ws.currency, { compactFrom: Infinity })?.short ?? v;

  // ── "What happens": the saved rules as plain sentences ────────────────
  const summary = $derived.by(() => {
    const s = form.baseline;
    if (!s) return [];
    const lines: string[] = [];
    lines.push(
      s.deductFromSales
        ? m.settings_inv_sum_deduct_on({ vertical, low: s.lowPortionThreshold })
        : m.settings_inv_sum_deduct_off(),
    );
    lines.push(
      `${s.pos === 'warn' ? m.settings_inv_sum_till_warn() : m.settings_inv_sum_till_off()} ${
        s.online === 'block'
          ? m.settings_inv_sum_online_block()
          : s.online === 'warn'
            ? m.settings_inv_sum_online_warn()
            : m.settings_inv_sum_online_off()
      }`,
    );
    lines.push(
      `${
        s.requireApprovalOutsideTolerance
          ? m.settings_inv_sum_counts({ pct: s.varianceTargetPct })
          : m.settings_inv_sum_counts_free()
      }${Number(s.ownerNotifyValue) > 0 ? ` ${m.settings_inv_sum_alert({ amount: money(s.ownerNotifyValue) })}` : ''}`,
    );
    if (Number(s.poApprovalThreshold) > 0)
      lines.push(m.settings_inv_sum_po({ amount: money(s.poApprovalThreshold) }));
    return lines;
  });
  const disabled = $derived(!form.editable);
  const ownerOnly = (help: string) =>
    ownerControls ? help : `${help} ${m.settings_inv_owner_only()}`;
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_inventory(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader title={m.inv_title()} description={m.settings_inv_lead()} />

  {#if settings.error instanceof ApiError && settings.error.code === 'FEATURE_DISABLED'}
    <PageEmpty
      kind="locked"
      title={m.inv_off_title()}
      description={m.inv_settings_off_body()}
      action={ws.access.sections.features.read
        ? { label: m.settings_layout_open_features(), href: `${ws.base}/features` }
        : null}
    />
  {:else if settings.isError}
    <ErrorState
      message={m.settings_inv_error()}
      onRetry={() => settings.refetch()}
      retrying={settings.isFetching}
    />
  {:else if !form.loaded || !form.draft}
    <FormSkeleton rows={8} toggles />
  {:else}
    {@const d = form.draft}
    {#if ws.access.graceReadOnly}
      <Alert tone="warning" title={m.inv_settings_grace_title()}>
        {m.inv_settings_grace_body()}
      </Alert>
    {:else if disabled}
      <p class="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon name="eye" size={16} />{m.settings_inv_read_only()}
      </p>
    {/if}
    <ConflictAlert {form} />

    <section
      aria-labelledby="inv-summary"
      class="rounded-2xl border bg-card px-5 py-4"
      data-testid="inventory-summary"
    >
      <h2 id="inv-summary" class="text-sm font-semibold text-foreground">
        {m.settings_inv_summary_title({ business: ws.name })}
      </h2>
      <ul class="mt-3 flex flex-col gap-2 text-[0.8125rem] leading-5 text-foreground">
        {#each summary as line, i (i)}
          <li class="flex items-start gap-2">
            <Icon name="check-circle" size={16} class="mt-0.5 shrink-0 text-success" />
            <span class="text-pretty">{line}</span>
          </li>
        {/each}
      </ul>
    </section>

    <div class="flex flex-col gap-8">
      <SettingsGroup
        id="sales"
        title={m.settings_inv_g_sell()}
        description={m.settings_inv_g_sell_desc({ vertical })}
      >
        <SettingRow
          label={m.settings_inv_deduct({ vertical })}
          description={d.deductFromSales
            ? m.settings_inv_deduct_on({ vertical })
            : m.settings_inv_deduct_off({ vertical })}
          {disabled}
        >
          {#snippet control()}
            <Switch
              {disabled}
              bind:checked={
                () => d.deductFromSales, (v) => (form.draft = { ...d, deductFromSales: v })
              }
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          indent
          label={m.settings_inv_low()}
          description={m.settings_inv_low_desc({ vertical })}
          disabled={disabled || !d.deductFromSales}
          error={errors.lowPortionThreshold}
        >
          {#snippet control()}
            <span class="flex items-center gap-2">
              <Input
                bind:value={form.draft!.lowPortionThreshold}
                inputmode="numeric"
                class="w-20 text-right tabular-nums"
                disabled={disabled || !d.deductFromSales}
              />
              <span class="text-sm text-muted-foreground">{m.settings_inv_unit({ vertical })}</span>
            </span>
          {/snippet}
        </SettingRow>
        {#if kitchen}
          <SettingRow
            label={m.inv_settings_food_cost()}
            description={m.inv_settings_food_cost_help()}
            {disabled}
            error={errors.foodCostTargetPct}
          >
            {#snippet control()}
              <Input
                bind:value={form.draft!.foodCostTargetPct}
                inputmode="numeric"
                class="w-20 text-right tabular-nums"
                {disabled}
              />
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>

      <SettingsGroup
        id="availability"
        title={m.settings_inv_g_out({ vertical })}
        description={m.settings_inv_g_out_desc({ vertical })}
      >
        <SettingRow
          label={m.settings_inv_till()}
          description={m.settings_inv_till_desc({ vertical })}
          {disabled}
        >
          {#snippet control()}
            <Select
              value={d.pos}
              options={POS_OPTIONS}
              {disabled}
              onValueChange={(v) => (form.draft = { ...d, pos: v })}
              class="w-64"
            />
          {/snippet}
        </SettingRow>
        {#if kitchen}
          <SettingRow
            label={m.inv_settings_qr_title()}
            description={m.inv_settings_qr_help()}
            {disabled}
          >
            {#snippet control()}
              <Select
                value={d.qr}
                options={CUSTOMER_OPTIONS}
                {disabled}
                onValueChange={(v) => (form.draft = { ...d, qr: v })}
                class="w-64"
              />
            {/snippet}
          </SettingRow>
        {/if}
        <SettingRow
          label={m.settings_inv_online()}
          description={m.settings_inv_online_desc({ vertical })}
          {disabled}
        >
          {#snippet control()}
            <Select
              value={d.online}
              options={CUSTOMER_OPTIONS}
              {disabled}
              onValueChange={(v) => (form.draft = { ...d, online: v })}
              class="w-64"
            />
          {/snippet}
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        id="counts"
        title={m.settings_inv_g_counts()}
        description={m.settings_inv_g_counts_desc({ vertical })}
      >
        <SettingRow
          label={m.settings_inv_approval()}
          description={m.settings_inv_approval_desc()}
          {disabled}
        >
          {#snippet control()}
            <Switch
              {disabled}
              bind:checked={
                () => d.requireApprovalOutsideTolerance,
                (v) => (form.draft = { ...d, requireApprovalOutsideTolerance: v })
              }
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          label={m.settings_inv_blind()}
          description={m.settings_inv_blind_desc()}
          {disabled}
        >
          {#snippet control()}
            <Switch
              {disabled}
              bind:checked={
                () => d.blindCountsForStaff, (v) => (form.draft = { ...d, blindCountsForStaff: v })
              }
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          label={m.settings_inv_target()}
          description={m.settings_inv_target_desc()}
          {disabled}
          error={errors.varianceTargetPct}
        >
          {#snippet control()}
            <span class="flex items-center gap-2">
              <Input
                bind:value={form.draft!.varianceTargetPct}
                inputmode="decimal"
                class="w-20 text-right tabular-nums"
                {disabled}
              />
              <span class="text-sm whitespace-nowrap text-muted-foreground"
                >{m.settings_inv_unit_pct_sales()}</span
              >
            </span>
          {/snippet}
        </SettingRow>
        <SettingRow
          label={m.settings_inv_alert()}
          description={m.settings_inv_alert_desc()}
          {disabled}
          error={errors.ownerNotifyValue}
        >
          {#snippet control()}
            <MoneyInput
              bind:value={form.draft!.ownerNotifyValue}
              currency={ws.currency}
              class="w-36"
              {disabled}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          label={m.inv_settings_count_approval()}
          description={ownerOnly(m.inv_settings_count_approval_help())}
          disabled={disabled || !ownerControls}
          error={errors.countApprovalThreshold}
        >
          {#snippet control()}
            <MoneyInput
              bind:value={form.draft!.countApprovalThreshold}
              currency={ws.currency}
              decimals={0}
              class="w-36"
              disabled={disabled || !ownerControls}
            />
          {/snippet}
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        id="receiving"
        title={m.settings_inv_g_deliveries()}
        description={m.settings_inv_g_deliveries_desc()}
      >
        <SettingRow
          label={m.settings_inv_receiving({ vertical })}
          description={d.receivingToleranceEnforced
            ? m.settings_inv_receiving_on({ vertical })
            : m.settings_inv_receiving_off({ vertical })}
          {disabled}
        >
          {#snippet control()}
            <Switch
              {disabled}
              bind:checked={
                () => d.receivingToleranceEnforced,
                (v) => (form.draft = { ...d, receivingToleranceEnforced: v })
              }
            />
          {/snippet}
        </SettingRow>
        {#if kitchen}
          <SettingRow
            indent
            label={m.inv_settings_closes_within()}
            description={m.inv_settings_closes_within_help()}
            disabled={disabled || !d.receivingToleranceEnforced}
            error={errors.receivingTolerancePct}
          >
            {#snippet control()}
              <Input
                bind:value={form.draft!.receivingTolerancePct}
                inputmode="decimal"
                class="w-20 text-right tabular-nums"
                disabled={disabled || !d.receivingToleranceEnforced}
              />
            {/snippet}
          </SettingRow>
        {/if}
        <SettingRow
          indent
          label={m.settings_inv_over_max({ vertical })}
          description={m.settings_inv_over_max_desc()}
          disabled={disabled || !d.receivingToleranceEnforced}
          error={errors.receivingOverMaxPct}
        >
          {#snippet control()}
            <span class="flex items-center gap-2">
              <Input
                bind:value={form.draft!.receivingOverMaxPct}
                inputmode="decimal"
                class="w-20 text-right tabular-nums"
                disabled={disabled || !d.receivingToleranceEnforced}
              />
              <span class="text-sm text-muted-foreground">%</span>
            </span>
          {/snippet}
        </SettingRow>
        {#if kitchen}
          <SettingRow
            label={m.inv_settings_prep_field()}
            description={m.inv_settings_prep_help()}
            {disabled}
            error={errors.prepYieldTolerancePct}
          >
            {#snippet control()}
              <Input
                bind:value={form.draft!.prepYieldTolerancePct}
                inputmode="decimal"
                class="w-20 text-right tabular-nums"
                {disabled}
              />
            {/snippet}
          </SettingRow>
        {/if}
        <SettingRow
          label={m.settings_inv_po()}
          description={ownerOnly(m.settings_inv_po_desc())}
          disabled={disabled || !ownerControls}
          error={errors.poApprovalThreshold}
        >
          {#snippet control()}
            <MoneyInput
              bind:value={form.draft!.poApprovalThreshold}
              currency={ws.currency}
              decimals={0}
              class="w-36"
              disabled={disabled || !ownerControls}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          label={m.inv_settings_receipt_cost()}
          description={ownerOnly(m.inv_settings_receipt_cost_help())}
          disabled={disabled || !ownerControls}
          error={errors.receiptCostTolerancePct}
        >
          {#snippet control()}
            <Input
              bind:value={form.draft!.receiptCostTolerancePct}
              inputmode="decimal"
              class="w-20 text-right tabular-nums"
              disabled={disabled || !ownerControls}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          label={m.inv_settings_bill_price()}
          description={ownerOnly(m.inv_settings_bill_price_help())}
          disabled={disabled || !ownerControls}
          error={errors.billPriceTolerancePct}
        >
          {#snippet control()}
            <Input
              bind:value={form.draft!.billPriceTolerancePct}
              inputmode="decimal"
              class="w-20 text-right tabular-nums"
              disabled={disabled || !ownerControls}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          label={m.inv_settings_bill_qty()}
          description={ownerOnly(m.inv_settings_bill_qty_help())}
          disabled={disabled || !ownerControls}
          error={errors.billQtyTolerancePct}
        >
          {#snippet control()}
            <Input
              bind:value={form.draft!.billQtyTolerancePct}
              inputmode="decimal"
              class="w-20 text-right tabular-nums"
              disabled={disabled || !ownerControls}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          label={m.inv_settings_transfer_valuation()}
          description={ownerOnly(m.inv_settings_transfer_valuation_help())}
          disabled={disabled || !ownerControls}
        >
          {#snippet control()}
            <Select
              value={d.transferInvoiceValuation}
              options={valuationOptions}
              disabled={disabled || !ownerControls}
              onValueChange={(v) =>
                (form.draft = {
                  ...form.draft!,
                  transferInvoiceValuation: v === 'cost_plus_10' ? 'cost_plus_10' : 'wac',
                })}
              class="w-56"
            />
          {/snippet}
        </SettingRow>
        {#snippet footnote()}{#if !kitchen}{m.settings_inv_pieces_note()}{/if}{/snippet}
      </SettingsGroup>

      {#if kitchen}
        <SettingsGroup
          id="tolerance"
          title={m.inv_settings_bands()}
          description={m.inv_settings_bands_desc()}
        >
          {#each TOLERANCE_GROUPS as g (g)}
            {@const t = d.tolerances[g]}
            {@const unit = g === 'count_items' ? 'pc' : 'g / ml'}
            <SettingRow
              label={toleranceGroupLabel(g)}
              description={isDefault(g, t) ? m.inv_settings_default() : undefined}
              {disabled}
              error={errors[`tol.${g}.pct`] ?? errors[`tol.${g}.abs`] ?? null}
            >
              {#snippet control()}
                <span class="flex items-center gap-2">
                  <Input
                    aria-label={m.inv_settings_group_pct({ group: toleranceGroupLabel(g) })}
                    value={t.pct}
                    oninput={(e) =>
                      (form.draft = {
                        ...d,
                        tolerances: { ...d.tolerances, [g]: { ...t, pct: e.currentTarget.value } },
                      })}
                    inputmode="decimal"
                    class="w-20 text-right tabular-nums"
                    {disabled}
                  />
                  <span class="text-sm text-muted-foreground" aria-hidden="true">%</span>
                  <span class="text-sm text-muted-foreground">{m.inv_settings_or_at_least()}</span>
                  <Input
                    aria-label={m.inv_settings_group_abs({ group: toleranceGroupLabel(g), unit })}
                    value={t.absBase}
                    oninput={(e) =>
                      (form.draft = {
                        ...d,
                        tolerances: {
                          ...d.tolerances,
                          [g]: { ...t, absBase: e.currentTarget.value },
                        },
                      })}
                    inputmode="decimal"
                    class="w-24 text-right tabular-nums"
                    {disabled}
                  />
                  <span class="text-sm whitespace-nowrap text-muted-foreground" aria-hidden="true"
                    >{unit}</span
                  >
                </span>
              {/snippet}
            </SettingRow>
          {/each}
        </SettingsGroup>
      {/if}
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
