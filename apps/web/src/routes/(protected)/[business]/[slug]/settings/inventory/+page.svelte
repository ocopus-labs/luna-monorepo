<script lang="ts">
  import {
    ApiError,
    fetchInventorySettings,
    inventoryKeys,
    saveInventorySettings,
    toPresentedError,
    type InventorySettingsView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Field, Input, Select, Switch } from '@ocopus/ui';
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
   * Settings › Inventory, phase A (inventory-brief §2.4, §6.9, D5, D24): each
   * automation has its own switch. Sales deduction off is "stock book" mode;
   * availability is per channel; the low-portion threshold and food-cost
   * target feed the catalog and POS. Saved with the section version
   * (409 SETTINGS_CONFLICT) and audited on the server.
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
  }
  const toDraft = (s: InventorySettingsView): Draft => ({
    deductFromSales: s.deductFromSales,
    pos: s.availability.pos,
    qr: s.availability.qr,
    online: s.availability.online,
    lowPortionThreshold: String(s.lowPortionThreshold),
    foodCostTargetPct: String(s.foodCostTargetPct),
  });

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

  <SaveBar {forms} />
{/if}
