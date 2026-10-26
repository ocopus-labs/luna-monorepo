<script lang="ts">
  import {
    ApiError,
    fetchInventorySettings,
    formatMoney,
    inventoryKeys,
    saveInventorySettings,
    toPresentedError,
    type InventorySettingsView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    TOLERANCE_DEFAULTS,
    TOLERANCE_GROUPS,
    type ToleranceGroup,
    canOverrideReceiptCost,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { toleranceGroupLabel } from '$lib/inventory/labels';
  import { Alert, Field, Input, MoneyInput, Select, Switch } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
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
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';

  /**
   * Settings › Inventory (inventory-brief §2.4, §6.9, §9.2, D5, D11, D13,
   * D24): each automation has its own switch. Sales deduction off is "stock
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

  const POS_OPTIONS = $derived([
    { value: 'warn', label: m.inv_settings_pos_warn() },
    { value: 'off', label: m.inv_settings_ignore() },
  ]);
  const CUSTOMER_OPTIONS = $derived([
    { value: 'block', label: m.inv_settings_block() },
    { value: 'warn', label: m.inv_settings_keep_selling() },
    { value: 'off', label: m.inv_settings_ignore() },
  ]);
  const label = (opts: { value: string; label: string }[], v: string) =>
    opts.find((o) => o.value === v)?.label ?? v;
  // RX-11: the value transfer invoices to another GSTIN are raised at.
  const valuationOptions = $derived([
    { value: 'wac', label: m.inv_settings_transfer_valuation_wac() },
    { value: 'cost_plus_10', label: m.inv_settings_transfer_valuation_cost_plus_10() },
  ]);
  const channels = $derived([
    {
      key: 'pos' as const,
      title: m.inv_settings_pos_title(),
      help: m.inv_settings_pos_help(),
      options: POS_OPTIONS,
    },
    {
      key: 'qr' as const,
      title: m.inv_settings_qr_title(),
      help: m.inv_settings_qr_help(),
      options: CUSTOMER_OPTIONS,
    },
    {
      key: 'online' as const,
      title: m.inv_settings_online_title(),
      help: m.inv_settings_online_help(),
      options: CUSTOMER_OPTIONS,
    },
  ]);
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_inventory(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.inv_title()} lead={m.inv_settings_lead()} />

{#if settings.error instanceof ApiError && settings.error.code === 'FEATURE_DISABLED'}
  <StateNotice
    icon="lock"
    title={m.inv_off_title()}
    body={m.inv_settings_off_body()}
    href={ws.access.sections.features.read ? `${ws.base}/features` : null}
    action={m.settings_layout_open_features()}
  />
{:else if settings.isError}
  <SectionError
    what={m.inv_settings_what()}
    message={toPresentedError(settings.error).message}
    onRetry={() => settings.refetch()}
    retrying={settings.isFetching}
  />
{:else}
  {#if ws.access.graceReadOnly}
    <Alert tone="warning" title={m.inv_settings_grace_title()} class="mb-6">
      {m.inv_settings_grace_body()}
    </Alert>
  {/if}

  <SettingsBlock
    id="sales"
    title={m.inv_settings_sales()}
    description={m.inv_settings_sales_desc()}
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={2} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label={m.inv_settings_deduct()}
          value={form.draft.deductFromSales ? m.settings_on() : m.settings_off()}
        />
        <ReadOnlyRow
          label={m.inv_settings_low_at()}
          value={m.inv_settings_portions_or_fewer({ count: form.draft.lowPortionThreshold })}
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
            >{m.inv_settings_deduct()}</Field.Label
          >
          <Field.Description>
            {d.deductFromSales ? m.inv_settings_deduct_on() : m.inv_settings_deduct_off()}
          </Field.Description>
        </div>
        <Switch
          bind:checked={() => d.deductFromSales, (v) => (form.draft = { ...d, deductFromSales: v })}
          class="mt-0.5"
        />
      </Field.Root>
      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root invalid={!!errors.lowPortionThreshold}>
          <Field.Label>{m.inv_settings_show_low_at()}</Field.Label>
          <Input
            bind:value={form.draft.lowPortionThreshold}
            inputmode="numeric"
            class="tabular-nums"
          />
          <Field.Description>{m.inv_settings_show_low_help()}</Field.Description>
          <Field.Error message={errors.lowPortionThreshold} />
        </Field.Root>
        <Field.Root invalid={!!errors.foodCostTargetPct}>
          <Field.Label>{m.inv_settings_food_cost()}</Field.Label>
          <Input
            bind:value={form.draft.foodCostTargetPct}
            inputmode="numeric"
            class="tabular-nums"
          />
          <Field.Description>{m.inv_settings_food_cost_help()}</Field.Description>
          <Field.Error message={errors.foodCostTargetPct} />
        </Field.Root>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="availability"
    title={m.inv_settings_runs_out()}
    description={m.inv_settings_runs_out_desc()}
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={3} />
    {:else}
      {@const d = form.draft}
      <div class="flex flex-col divide-y">
        {#each channels as c (c.key)}
          {#if form.editable}
            <Field.Root class="grid gap-3 py-4 first:pt-0 sm:grid-cols-[1fr_15rem] sm:items-center">
              <div class="flex min-w-0 flex-col gap-0.5">
                <Field.Label class="text-sm font-medium text-foreground">{c.title}</Field.Label>
                <Field.Description>{c.help}</Field.Description>
              </div>
              <Select
                value={d[c.key]}
                options={c.options}
                onValueChange={(v) => (form.draft = { ...d, [c.key]: v })}
              />
            </Field.Root>
          {:else}
            <ReadOnlyRow label={c.title} value={label(c.options, d[c.key])} />
          {/if}
        {/each}
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="counts"
    title={m.inv_settings_counts()}
    description={m.inv_settings_counts_desc()}
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={4} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label={m.inv_settings_approval()}
          value={form.draft.requireApprovalOutsideTolerance ? m.settings_on() : m.settings_off()}
        />
        <ReadOnlyRow
          label={m.inv_settings_blind()}
          value={form.draft.blindCountsForStaff ? m.settings_on() : m.settings_off()}
        />
        <ReadOnlyRow
          label={m.inv_settings_variance_target()}
          value={m.inv_settings_pct_of_sales({ pct: form.draft.varianceTargetPct })}
        />
        <ReadOnlyRow
          label={m.inv_settings_tell_owner()}
          value={formatMoney(form.draft.ownerNotifyValue, ws.currency)}
        />
        <ReadOnlyRow
          label={m.inv_settings_count_approval()}
          value={Number(form.draft.countApprovalThreshold) > 0
            ? formatMoney(form.draft.countApprovalThreshold, ws.currency)
            : m.settings_off()}
        />
      </div>
    {:else}
      {@const d = form.draft}
      <div class="flex flex-col divide-y">
        <Field.Root
          orientation="horizontal"
          class="flex-nowrap items-start justify-between gap-6 pb-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label class="text-sm font-medium text-foreground"
              >{m.inv_settings_approval()}</Field.Label
            >
            <Field.Description>
              {d.requireApprovalOutsideTolerance
                ? m.inv_settings_approval_on()
                : m.inv_settings_approval_off()}
            </Field.Description>
          </div>
          <Switch
            bind:checked={
              () => d.requireApprovalOutsideTolerance,
              (v) => (form.draft = { ...d, requireApprovalOutsideTolerance: v })
            }
            class="mt-0.5"
          />
        </Field.Root>
        <Field.Root
          orientation="horizontal"
          class="flex-nowrap items-start justify-between gap-6 py-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label class="text-sm font-medium text-foreground"
              >{m.inv_settings_blind()}</Field.Label
            >
            <Field.Description>{m.inv_settings_blind_help()}</Field.Description>
          </div>
          <Switch
            bind:checked={
              () => d.blindCountsForStaff, (v) => (form.draft = { ...d, blindCountsForStaff: v })
            }
            class="mt-0.5"
          />
        </Field.Root>
        <div class="grid gap-5 pt-4 sm:grid-cols-2">
          <Field.Root invalid={!!errors.varianceTargetPct}>
            <Field.Label>{m.inv_settings_variance_target_field()}</Field.Label>
            <Input
              bind:value={form.draft.varianceTargetPct}
              inputmode="decimal"
              class="tabular-nums"
            />
            <Field.Description>{m.inv_settings_variance_target_help()}</Field.Description>
            <Field.Error message={errors.varianceTargetPct} />
          </Field.Root>
          <Field.Root invalid={!!errors.ownerNotifyValue}>
            <Field.Label>{m.inv_settings_tell_owner()}</Field.Label>
            <MoneyInput bind:value={form.draft.ownerNotifyValue} currency={ws.currency} />
            <Field.Description>{m.inv_settings_tell_owner_help()}</Field.Description>
            <Field.Error message={errors.ownerNotifyValue} />
          </Field.Root>
          <Field.Root invalid={!!errors.countApprovalThreshold}>
            <Field.Label>{m.inv_settings_count_approval()}</Field.Label>
            <MoneyInput
              bind:value={form.draft.countApprovalThreshold}
              currency={ws.currency}
              decimals={0}
              disabled={!ownerControls}
            />
            <Field.Description
              >{m.inv_settings_count_approval_help()}{ownerControls
                ? ''
                : ` ${m.inv_settings_owner_only()}`}</Field.Description
            >
            <Field.Error message={errors.countApprovalThreshold} />
          </Field.Root>
        </div>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="receiving"
    title={m.inv_settings_receiving()}
    description={m.inv_settings_receiving_desc()}
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={4} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label={m.inv_settings_receiving_tol()}
          value={form.draft.receivingToleranceEnforced
            ? m.inv_settings_receiving_value({
                pct: form.draft.receivingTolerancePct,
                over: form.draft.receivingOverMaxPct,
              })
            : m.settings_off()}
        />
        <ReadOnlyRow
          label={m.inv_settings_prep_yield()}
          value={m.inv_settings_prep_yield_value({ pct: form.draft.prepYieldTolerancePct })}
        />
        <ReadOnlyRow
          label={m.inv_settings_po_approval()}
          value={Number(form.draft.poApprovalThreshold) > 0
            ? formatMoney(form.draft.poApprovalThreshold, ws.currency)
            : m.settings_off()}
        />
      </div>
    {:else}
      {@const d = form.draft}
      <div class="flex flex-col divide-y">
        <Field.Root
          orientation="horizontal"
          class="flex-nowrap items-start justify-between gap-6 pb-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label class="text-sm font-medium text-foreground"
              >{m.inv_settings_receiving_tol()}</Field.Label
            >
            <Field.Description>
              {d.receivingToleranceEnforced
                ? m.inv_settings_receiving_on()
                : m.inv_settings_receiving_off()}
            </Field.Description>
          </div>
          <Switch
            bind:checked={
              () => d.receivingToleranceEnforced,
              (v) => (form.draft = { ...d, receivingToleranceEnforced: v })
            }
            class="mt-0.5"
          />
        </Field.Root>
        <div class="grid gap-5 py-4 sm:grid-cols-2">
          <Field.Root invalid={!!errors.receivingTolerancePct}>
            <Field.Label>{m.inv_settings_closes_within()}</Field.Label>
            <Input
              bind:value={form.draft.receivingTolerancePct}
              inputmode="decimal"
              class="tabular-nums"
              disabled={!d.receivingToleranceEnforced}
            />
            <Field.Description>{m.inv_settings_closes_within_help()}</Field.Description>
            <Field.Error message={errors.receivingTolerancePct} />
          </Field.Root>
          <Field.Root invalid={!!errors.receivingOverMaxPct}>
            <Field.Label>{m.inv_settings_over_max()}</Field.Label>
            <Input
              bind:value={form.draft.receivingOverMaxPct}
              inputmode="decimal"
              class="tabular-nums"
              disabled={!d.receivingToleranceEnforced}
            />
            <Field.Description>{m.inv_settings_over_max_help()}</Field.Description>
            <Field.Error message={errors.receivingOverMaxPct} />
          </Field.Root>
        </div>
        <div class="grid gap-5 pt-4 sm:grid-cols-2">
          <Field.Root invalid={!!errors.prepYieldTolerancePct}>
            <Field.Label>{m.inv_settings_prep_field()}</Field.Label>
            <Input
              bind:value={form.draft.prepYieldTolerancePct}
              inputmode="decimal"
              class="tabular-nums"
            />
            <Field.Description>{m.inv_settings_prep_help()}</Field.Description>
            <Field.Error message={errors.prepYieldTolerancePct} />
          </Field.Root>
          <Field.Root invalid={!!errors.poApprovalThreshold}>
            <Field.Label>{m.inv_settings_po_approval()}</Field.Label>
            <MoneyInput
              bind:value={form.draft.poApprovalThreshold}
              currency={ws.currency}
              decimals={0}
              disabled={!ownerControls}
            />
            <Field.Description
              >{m.inv_settings_po_approval_help()}{ownerControls
                ? ''
                : ` ${m.inv_settings_owner_only()}`}</Field.Description
            >
            <Field.Error message={errors.poApprovalThreshold} />
          </Field.Root>
          <Field.Root invalid={!!errors.receiptCostTolerancePct}>
            <Field.Label>{m.inv_settings_receipt_cost()}</Field.Label>
            <Input
              bind:value={form.draft.receiptCostTolerancePct}
              inputmode="decimal"
              class="tabular-nums"
              disabled={!ownerControls}
            />
            <Field.Description
              >{m.inv_settings_receipt_cost_help()}{ownerControls
                ? ''
                : ` ${m.inv_settings_owner_only()}`}</Field.Description
            >
            <Field.Error message={errors.receiptCostTolerancePct} />
          </Field.Root>
          <Field.Root invalid={!!errors.billPriceTolerancePct}>
            <Field.Label>{m.inv_settings_bill_price()}</Field.Label>
            <Input
              bind:value={form.draft.billPriceTolerancePct}
              inputmode="decimal"
              class="tabular-nums"
              disabled={!ownerControls}
            />
            <Field.Description
              >{m.inv_settings_bill_price_help()}{ownerControls
                ? ''
                : ` ${m.inv_settings_owner_only()}`}</Field.Description
            >
            <Field.Error message={errors.billPriceTolerancePct} />
          </Field.Root>
          <Field.Root invalid={!!errors.billQtyTolerancePct}>
            <Field.Label>{m.inv_settings_bill_qty()}</Field.Label>
            <Input
              bind:value={form.draft.billQtyTolerancePct}
              inputmode="decimal"
              class="tabular-nums"
              disabled={!ownerControls}
            />
            <Field.Description
              >{m.inv_settings_bill_qty_help()}{ownerControls
                ? ''
                : ` ${m.inv_settings_owner_only()}`}</Field.Description
            >
            <Field.Error message={errors.billQtyTolerancePct} />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.inv_settings_transfer_valuation()}</Field.Label>
            <Select
              value={form.draft.transferInvoiceValuation}
              options={valuationOptions}
              disabled={!ownerControls}
              onValueChange={(v) =>
                (form.draft = {
                  ...form.draft!,
                  transferInvoiceValuation: v === 'cost_plus_10' ? 'cost_plus_10' : 'wac',
                })}
            />
            <Field.Description
              >{m.inv_settings_transfer_valuation_help()}{ownerControls
                ? ''
                : ` ${m.inv_settings_owner_only()}`}</Field.Description
            >
          </Field.Root>
        </div>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="tolerance"
    title={m.inv_settings_bands()}
    description={m.inv_settings_bands_desc()}
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={6} />
    {:else}
      {@const d = form.draft}
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-sm">
          <caption class="sr-only">{m.inv_settings_bands_caption()}</caption>
          <thead>
            <tr class="border-b text-left text-xs text-muted-foreground">
              <th scope="col" class="py-2 pr-3 font-medium">{m.inv_settings_group()}</th>
              <th scope="col" class="py-2 pr-3 font-medium">{m.inv_item_pct_of_usage()}</th>
              <th scope="col" class="py-2 font-medium">{m.inv_settings_or_at_least()}</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            {#each TOLERANCE_GROUPS as g (g)}
              {@const t = d.tolerances[g]}
              {@const unit = g === 'count_items' ? 'pc' : 'g / ml'}
              <tr>
                <th scope="row" class="py-2 pr-3 text-left font-normal">
                  <span class="block text-foreground">{toleranceGroupLabel(g)}</span>
                  {#if isDefault(g, t)}<span class="text-xs text-muted-foreground"
                      >{m.inv_settings_default()}</span
                    >{/if}
                </th>
                <td class="py-2 pr-3">
                  {#if form.editable}
                    <Field.Root invalid={!!errors[`tol.${g}.pct`]}>
                      <Field.Label class="sr-only"
                        >{m.inv_settings_group_pct({ group: toleranceGroupLabel(g) })}</Field.Label
                      >
                      <div class="flex items-center gap-2">
                        <Input
                          value={t.pct}
                          oninput={(e) =>
                            (form.draft = {
                              ...d,
                              tolerances: {
                                ...d.tolerances,
                                [g]: { ...t, pct: e.currentTarget.value },
                              },
                            })}
                          inputmode="decimal"
                          class="w-20 tabular-nums"
                        />
                        <span class="text-muted-foreground" aria-hidden="true">%</span>
                      </div>
                      <Field.Error message={errors[`tol.${g}.pct`]} />
                    </Field.Root>
                  {:else}<span class="tabular-nums">{t.pct}%</span>{/if}
                </td>
                <td class="py-2">
                  {#if form.editable}
                    <Field.Root invalid={!!errors[`tol.${g}.abs`]}>
                      <Field.Label class="sr-only"
                        >{m.inv_settings_group_abs({
                          group: toleranceGroupLabel(g),
                          unit,
                        })}</Field.Label
                      >
                      <div class="flex items-center gap-2">
                        <Input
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
                          class="w-24 tabular-nums"
                        />
                        <span class="whitespace-nowrap text-muted-foreground" aria-hidden="true"
                          >{unit}</span
                        >
                      </div>
                      <Field.Error message={errors[`tol.${g}.abs`]} />
                    </Field.Root>
                  {:else}<span class="tabular-nums">{t.absBase} {unit}</span>{/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
