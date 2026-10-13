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
    TOLERANCE_GROUP_LABELS,
    TOLERANCE_GROUPS,
    type ToleranceGroup,
  } from '@ocopus/domain/browser';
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
  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: 'Inventory',
      seed: () => (settings.data ? toDraft(settings.data) : null),
      editable: () => editable,
      validate: (d) => {
        const e: Record<string, string> = {};
        const low = d.lowPortionThreshold.trim();
        if (!INT.test(low) || Number(low) > 1000)
          e.lowPortionThreshold = 'Enter a whole number from 0 to 1000.';
        const fc = d.foodCostTargetPct.trim();
        if (!INT.test(fc) || Number(fc) < 1 || Number(fc) > 100)
          e.foodCostTargetPct = 'Enter 1 to 100.';
        const vt = d.varianceTargetPct.trim();
        if (!/^\d+(\.\d)?$/.test(vt) || Number(vt) < 0.1 || Number(vt) > 100)
          e.varianceTargetPct = 'Enter 0.1 to 100.';
        const on = d.ownerNotifyValue.trim();
        if (!/^\d+(\.\d{1,2})?$/.test(on) || Number(on) > 10_000_000)
          e.ownerNotifyValue = 'Enter an amount, or 0 to never alert.';
        const pct = (v: string, max: number) => /^\d+(\.\d)?$/.test(v.trim()) && Number(v) <= max;
        if (!pct(d.receivingTolerancePct, 20)) e.receivingTolerancePct = 'Enter 0 to 20.';
        if (!pct(d.receivingOverMaxPct, 100)) e.receivingOverMaxPct = 'Enter 0 to 100.';
        if (!pct(d.prepYieldTolerancePct, 50)) e.prepYieldTolerancePct = 'Enter 0 to 50.';
        for (const g of TOLERANCE_GROUPS) {
          const t = d.tolerances[g];
          if (!DEC.test(t.pct.trim()) || Number(t.pct) > 50) e[`tol.${g}.pct`] = '0 to 50.';
          if (!DEC.test(t.absBase.trim()) || Number(t.absBase) > 100000)
            e[`tol.${g}.abs`] = '0 to 100,000.';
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

  const POS_OPTIONS = [
    { value: 'warn', label: 'Warn, sell on confirm' },
    { value: 'off', label: 'Ignore stock' },
  ];
  const CUSTOMER_OPTIONS = [
    { value: 'block', label: 'Show sold out' },
    { value: 'warn', label: 'Keep selling' },
    { value: 'off', label: 'Ignore stock' },
  ];
  const label = (opts: { value: string; label: string }[], v: string) =>
    opts.find((o) => o.value === v)?.label ?? v;
  const channels = [
    {
      key: 'pos' as const,
      title: 'Till (POS)',
      help: 'When a dish is out by stock, staff see it and can still sell it after a confirm.',
      options: POS_OPTIONS,
    },
    {
      key: 'qr' as const,
      title: 'Table QR',
      help: 'What diners ordering at the table see for a dish that is out by stock.',
      options: CUSTOMER_OPTIONS,
    },
    {
      key: 'online' as const,
      title: 'Online store',
      help: 'What customers ordering for takeaway or delivery see.',
      options: CUSTOMER_OPTIONS,
    },
  ];
</script>

<svelte:head><title>Inventory · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Inventory"
  lead="How sales take stock, and what happens when something runs out."
/>

{#if settings.error instanceof ApiError && settings.error.code === 'FEATURE_DISABLED'}
  <StateNotice
    icon="lock"
    title="Inventory is turned off"
    body="Turn on Inventory in Features to track stock and stop selling what has run out."
    href={ws.access.sections.features.read ? `${ws.base}/features` : null}
    action="Open Features"
  />
{:else if settings.isError}
  <SectionError
    what="the inventory settings"
    message={toPresentedError(settings.error).message}
    onRetry={() => settings.refetch()}
    retrying={settings.isFetching}
  />
{:else}
  {#if ws.access.graceReadOnly}
    <Alert tone="warning" title="Extras are read-only" class="mb-6">
      Extras are read-only during the plan grace period. Stock keeps running; changes wait until the
      plan is upgraded.
    </Alert>
  {/if}

  <SettingsBlock
    id="sales"
    title="Sales"
    description="Each dish's recipe comes out of stock when the order is placed (or a QR order accepted), and goes back if the line is cancelled before the kitchen starts it."
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={2} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label="Deduct stock from sales"
          value={form.draft.deductFromSales ? 'On' : 'Off'}
        />
        <ReadOnlyRow label="Low at" value="{form.draft.lowPortionThreshold} portions or fewer" />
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
            >Deduct stock from sales</Field.Label
          >
          <Field.Description>
            {d.deductFromSales
              ? 'On. Sales take their recipes from stock.'
              : 'Off. Stock only changes when you add, waste, adjust or count. Recipes still cost your dishes.'}
          </Field.Description>
        </div>
        <Switch
          bind:checked={() => d.deductFromSales, (v) => (form.draft = { ...d, deductFromSales: v })}
          class="mt-0.5"
        />
      </Field.Root>
      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root invalid={!!errors.lowPortionThreshold}>
          <Field.Label>Show “low” at</Field.Label>
          <Input
            bind:value={form.draft.lowPortionThreshold}
            inputmode="numeric"
            class="tabular-nums"
          />
          <Field.Description>Portions left or fewer. The till shows “5 left”.</Field.Description>
          <Field.Error message={errors.lowPortionThreshold} />
        </Field.Root>
        <Field.Root invalid={!!errors.foodCostTargetPct}>
          <Field.Label>Food cost target (%)</Field.Label>
          <Input
            bind:value={form.draft.foodCostTargetPct}
            inputmode="numeric"
            class="tabular-nums"
          />
          <Field.Description
            >A dish above it is marked “High” beside its food cost on the item’s Recipe section.</Field.Description
          >
          <Field.Error message={errors.foodCostTargetPct} />
        </Field.Root>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="availability"
    title="When a dish runs out"
    description="A dish is out when its recipe can't be made from what's on hand. A dish you mark sold out yourself stays sold out whatever the stock says."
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
    title="Counts and variance"
    description="Weighing is never exact: small differences inside a line's band are absorbed when a count is posted. Lines outside it need a reason."
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={4} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label="Approval outside tolerance"
          value={form.draft.requireApprovalOutsideTolerance ? 'On' : 'Off'}
        />
        <ReadOnlyRow
          label="Blind counts for staff"
          value={form.draft.blindCountsForStaff ? 'On' : 'Off'}
        />
        <ReadOnlyRow label="Variance target" value="{form.draft.varianceTargetPct}% of sales" />
        <ReadOnlyRow
          label="Tell the owner at"
          value={formatMoney(form.draft.ownerNotifyValue, ws.currency)}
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
              >Approval outside tolerance</Field.Label
            >
            <Field.Description>
              {d.requireApprovalOutsideTolerance
                ? 'On. A manager posts lines outside tolerance, and not a count where they entered every such line themselves.'
                : 'Off. Any manager posts; lines outside tolerance still need a reason.'}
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
              >Blind counts for staff</Field.Label
            >
            <Field.Description>
              Staff counting a blind count don’t see what the records expect, so they count what’s
              there.
            </Field.Description>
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
            <Field.Label>Variance target (% of sales)</Field.Label>
            <Input
              bind:value={form.draft.varianceTargetPct}
              inputmode="decimal"
              class="tabular-nums"
            />
            <Field.Description>The variance report reads “above target” past it.</Field.Description>
            <Field.Error message={errors.varianceTargetPct} />
          </Field.Root>
          <Field.Root invalid={!!errors.ownerNotifyValue}>
            <Field.Label>Tell the owner at</Field.Label>
            <MoneyInput bind:value={form.draft.ownerNotifyValue} currency={ws.currency} />
            <Field.Description
              >A posted count this far off in total, either way. 0 never alerts.</Field.Description
            >
            <Field.Error message={errors.ownerNotifyValue} />
          </Field.Root>
        </div>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="receiving"
    title="Receiving and prep"
    description="Deliveries are weighed, and batches rarely come out exactly as the recipe says. These bands decide what closes on its own and what needs a reason or a note."
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={4} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label="Receiving tolerance"
          value={form.draft.receivingToleranceEnforced
            ? `±${form.draft.receivingTolerancePct}% closes a line, up to +${form.draft.receivingOverMaxPct}% over`
            : 'Off'}
        />
        <ReadOnlyRow
          label="Prep yield"
          value="±{form.draft.prepYieldTolerancePct}% without a note"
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
              >Receiving tolerance</Field.Label
            >
            <Field.Description>
              {d.receivingToleranceEnforced
                ? 'On. A line weighed close to what was ordered closes itself; a bigger delivery than the limit is refused until the order is raised.'
                : 'Off. A line closes only when all of it arrives or someone closes it short, and over-deliveries have no limit (they still need a reason).'}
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
            <Field.Label>Closes a weighed line within (± %)</Field.Label>
            <Input
              bind:value={form.draft.receivingTolerancePct}
              inputmode="decimal"
              class="tabular-nums"
              disabled={!d.receivingToleranceEnforced}
            />
            <Field.Description
              >9.85 kg of 10 kg is −1.5 %: inside 2 %, so the line closes. Things counted in pieces
              are exact.</Field.Description
            >
            <Field.Error message={errors.receivingTolerancePct} />
          </Field.Root>
          <Field.Root invalid={!!errors.receivingOverMaxPct}>
            <Field.Label>Accept over-deliveries up to (+ %)</Field.Label>
            <Input
              bind:value={form.draft.receivingOverMaxPct}
              inputmode="decimal"
              class="tabular-nums"
              disabled={!d.receivingToleranceEnforced}
            />
            <Field.Description>With a reason. More than this is refused.</Field.Description>
            <Field.Error message={errors.receivingOverMaxPct} />
          </Field.Root>
        </div>
        <div class="grid gap-5 pt-4 sm:grid-cols-2">
          <Field.Root invalid={!!errors.prepYieldTolerancePct}>
            <Field.Label>Prep yield without a note (± %)</Field.Label>
            <Input
              bind:value={form.draft.prepYieldTolerancePct}
              inputmode="decimal"
              class="tabular-nums"
            />
            <Field.Description
              >A batch that comes out further from the recipe than this asks why.</Field.Description
            >
            <Field.Error message={errors.prepYieldTolerancePct} />
          </Field.Root>
        </div>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="tolerance"
    title="Tolerance bands"
    description="The band is the larger of a % of what was used since the last count and a fixed amount. Things counted in pieces are exact by default. An item's own band, set on the item, wins."
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={6} />
    {:else}
      {@const d = form.draft}
      <div class="overflow-x-auto">
        <table class="w-full border-collapse text-sm">
          <caption class="sr-only">Tolerance band per group</caption>
          <thead>
            <tr class="border-b text-left text-xs text-muted-foreground">
              <th scope="col" class="py-2 pr-3 font-medium">Group</th>
              <th scope="col" class="py-2 pr-3 font-medium">% of usage</th>
              <th scope="col" class="py-2 font-medium">Or at least</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            {#each TOLERANCE_GROUPS as g (g)}
              {@const t = d.tolerances[g]}
              {@const unit = g === 'count_items' ? 'pc' : 'g / ml'}
              <tr>
                <th scope="row" class="py-2 pr-3 text-left font-normal">
                  <span class="block text-foreground">{TOLERANCE_GROUP_LABELS[g]}</span>
                  {#if isDefault(g, t)}<span class="text-xs text-muted-foreground">Default</span
                    >{/if}
                </th>
                <td class="py-2 pr-3">
                  {#if form.editable}
                    <Field.Root invalid={!!errors[`tol.${g}.pct`]}>
                      <Field.Label class="sr-only"
                        >{TOLERANCE_GROUP_LABELS[g]}: % of usage</Field.Label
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
                        >{TOLERANCE_GROUP_LABELS[g]}: at least, in {unit}</Field.Label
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
