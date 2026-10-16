<script lang="ts">
  import {
    fetchOfflineSettings,
    formatMoney,
    offlineSettingsKeys,
    saveOfflineSettings,
    toPresentedError,
    type OfflineSettingsView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    OFFLINE_SETTINGS_BOUNDS as B,
    OFFLINE_TENDERS,
    OFFLINE_TENDER_LABELS,
    STAFF_MAX_DISCOUNT_PERCENT as STAFF_PCT,
    type OfflineTender,
  } from '@ocopus/domain/browser';
  import { Checkbox, Field, Input, MoneyInput, Select, StatusBadge, Switch } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { OWNERS_ONLY } from '$lib/settings/access';
  import ReadOnlyRow from '$lib/settings/ReadOnlyRow.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';

  /**
   * Settings › Offline (OFF-02b API, OFF-02c page; offline-write-brief §6.4,
   * §8.1, §9, §18.1): whether this business's shared devices (tills, kitchen
   * screens, waiter phones in the app) may keep working when the internet is
   * down, for how long, and within which caps. Owners change it; managers
   * read it, because the caps bound what they may approve offline. Every
   * shared device picks the change up with its next grant (on its next
   * online start, or within the hour). Saved with the section version
   * (409 SETTINGS_CONFLICT) and audited.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const settings = createQuery(() => ({
    queryKey: offlineSettingsKeys.settings(ws.businessId),
    queryFn: () => fetchOfflineSettings(ws.client, ws.businessId),
    staleTime: 0,
  }));

  interface Draft {
    enabled: boolean;
    windowHours: string;
    tenders: OfflineTender[];
    cashPerPeriod: string;
    upiPerTxn: string;
    approveMaxPct: string;
    approveMaxPerOrder: string;
    approvePerPeriod: string;
  }
  const toDraft = (s: OfflineSettingsView): Draft => ({
    enabled: s.enabled,
    windowHours: String(s.windowHours),
    tenders: [...s.tenders],
    cashPerPeriod: String(s.cashPerPeriod),
    upiPerTxn: String(s.upiPerTxn),
    approveMaxPct: String(s.approveMaxPct),
    approveMaxPerOrder: String(s.approveMaxPerOrder),
    approvePerPeriod: String(s.approvePerPeriod),
  });

  const MONEY = /^\d+(\.\d{1,2})?$/;
  const inRange = (v: string, r: { min: number; max: number }) =>
    MONEY.test(v.trim()) && Number(v) >= r.min && Number(v) <= r.max;
  const currency = $derived(settings.data?.currency ?? ws.currency);
  const money = (v: string | number) => formatMoney(Number(v), currency);

  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: 'Offline',
      seed: () => (settings.data ? toDraft(settings.data) : null),
      editable: () => ws.access.sections.offline.write,
      validate: (d) => {
        const e: Record<string, string> = {};
        const w = Number(d.windowHours);
        if (!Number.isInteger(w) || w < B.windowHours.min || w > B.windowHours.max) {
          e.windowHours = `Pick ${B.windowHours.min / 24} to ${B.windowHours.max / 24} days.`;
        }
        if (!inRange(d.cashPerPeriod, B.cashPerPeriod)) {
          e.cashPerPeriod = `Enter an amount up to ${money(B.cashPerPeriod.max)}.`;
        }
        if (!inRange(d.upiPerTxn, B.upiPerTxn)) {
          e.upiPerTxn = `Enter an amount up to ${money(B.upiPerTxn.max)}.`;
        }
        if (!inRange(d.approveMaxPct, B.approveMaxPct)) e.approveMaxPct = 'Enter 0 to 100.';
        if (!inRange(d.approveMaxPerOrder, B.approveMaxPerOrder)) {
          e.approveMaxPerOrder = `Enter an amount up to ${money(B.approveMaxPerOrder.max)}.`;
        }
        if (!inRange(d.approvePerPeriod, B.approvePerPeriod)) {
          e.approvePerPeriod = `Enter an amount up to ${money(B.approvePerPeriod.max)}.`;
        }
        if (d.enabled && d.tenders.length === 0) e.tenders = 'Allow at least one way to pay.';
        return e;
      },
      save: async (d) => {
        const saved = await saveOfflineSettings(ws.client, ws.businessId, {
          enabled: d.enabled,
          windowHours: Number(d.windowHours),
          tenders: d.tenders,
          cashPerPeriod: Number(d.cashPerPeriod),
          upiPerTxn: Number(d.upiPerTxn),
          approveMaxPct: Number(d.approveMaxPct),
          approveMaxPerOrder: Number(d.approveMaxPerOrder),
          approvePerPeriod: Number(d.approvePerPeriod),
          expectedVersion: settings.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(offlineSettingsKeys.settings(ws.businessId), saved);
        return toDraft(saved);
      },
      refetch: () => settings.refetch(),
    }),
  );
  const errors = $derived(form.visibleErrors);

  const dayLabel = (h: number) =>
    h % 24 === 0 ? `${h / 24} ${h === 24 ? 'day' : 'days'}` : `${h} hours`;
  const windowOptions = $derived.by(() => {
    const hours = [24, 48, 72, 96, 120];
    const current = Number(form.draft?.windowHours);
    if (Number.isInteger(current) && !hours.includes(current)) hours.push(current);
    return hours
      .sort((a, b) => a - b)
      .map((h) => ({
        value: String(h),
        label: `${dayLabel(h)}${h === 72 ? ' (recommended)' : ''}`,
      }));
  });

  function toggleTender(t: OfflineTender, on: boolean) {
    if (!form.draft) return;
    const now = form.draft.tenders;
    form.draft = {
      ...form.draft,
      tenders: OFFLINE_TENDERS.filter((x) => (x === t ? on : now.includes(x))),
    };
  }

  const approvalsOff = $derived(
    !!form.draft &&
      (Number(form.draft.approveMaxPct) === 0 ||
        Number(form.draft.approveMaxPerOrder) === 0 ||
        Number(form.draft.approvePerPeriod) === 0),
  );
</script>

<svelte:head><title>Offline · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Offline"
  lead="Keep the tills, kitchen screens and waiter phones in the app working when the internet drops."
/>

{#if settings.isError}
  <SectionError
    what="the offline settings"
    message={toPresentedError(settings.error).message}
    onRetry={() => settings.refetch()}
    retrying={settings.isFetching}
  />
{:else}
  <SettingsBlock
    id="offline-selling"
    title="Offline selling"
    description="Each shared device gets a signed pass that lets the people with a PIN on it keep working without the internet. It renews every time the device is online."
  >
    {#snippet aside()}
      {#if form.draft}
        <StatusBadge
          tone={form.draft.enabled ? 'success' : 'neutral'}
          label={form.draft.enabled ? 'On' : 'Off'}
        />
      {/if}
    {/snippet}
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={2} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label="Offline selling" value={form.draft.enabled ? 'On' : 'Off'} />
        <ReadOnlyRow
          label="Works offline for up to"
          value={dayLabel(Number(form.draft.windowHours))}
        />
      </div>
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else}
      {@const d = form.draft}
      <ConflictAlert {form} />
      <div class="flex flex-col divide-y">
        <Field.Root
          orientation="horizontal"
          class="flex-nowrap items-start justify-between gap-6 pb-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label class="text-sm font-medium text-foreground"
              >Allow offline selling</Field.Label
            >
            <Field.Description>
              {d.enabled
                ? 'On. Devices stay usable in an outage; everything syncs when the internet is back.'
                : 'Off. Without the internet, devices only show what they saved.'}
            </Field.Description>
          </div>
          <Switch
            bind:checked={() => d.enabled, (v) => (form.draft = { ...d, enabled: v })}
            class="mt-0.5"
          />
        </Field.Root>
        <Field.Root
          invalid={!!errors.windowHours}
          disabled={!d.enabled}
          class="grid gap-3 pt-4 sm:grid-cols-[1fr_15rem] sm:items-center"
        >
          <div class="flex min-w-0 flex-col gap-0.5">
            <Field.Label class="text-sm font-medium text-foreground"
              >Works offline for up to</Field.Label
            >
            <Field.Description>
              How long a device may go without reaching the internet. Shorter is safer if a device
              is lost or someone leaves.
            </Field.Description>
            <Field.Error message={errors.windowHours} />
          </div>
          <Select
            value={d.windowHours}
            options={windowOptions}
            onValueChange={(v) => (form.draft = { ...d, windowHours: v })}
          />
        </Field.Root>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="offline-payments"
    title="Payments offline"
    description="Only these ways to pay are offered offline. UPI taken offline is checked against your bank after sync."
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={3} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label="Ways to pay"
          value={form.draft.tenders.map((t) => OFFLINE_TENDER_LABELS[t]).join(', ') || 'None'}
        />
        <ReadOnlyRow label="Per device, per outage" value={money(form.draft.cashPerPeriod)} />
        <ReadOnlyRow label="Largest UPI payment" value={money(form.draft.upiPerTxn)} />
      </div>
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else}
      {@const d = form.draft}
      <div class="flex flex-col divide-y">
        <fieldset
          class="flex min-w-0 flex-col gap-1 pb-4"
          disabled={!d.enabled}
          aria-describedby={errors.tenders ? 'offline-tenders-error' : undefined}
        >
          <legend class="mb-2 text-sm font-medium text-foreground">Ways to pay</legend>
          {#each OFFLINE_TENDERS as t (t)}
            <Field.Root
              orientation="horizontal"
              class="min-h-11 flex-nowrap items-center gap-3"
              disabled={!d.enabled}
            >
              <Checkbox
                checked={d.tenders.includes(t)}
                disabled={!d.enabled}
                onCheckedChange={(v) => toggleTender(t, v === true)}
              />
              <Field.Label class="text-sm font-normal text-foreground"
                >{OFFLINE_TENDER_LABELS[t]}</Field.Label
              >
            </Field.Root>
          {/each}
          <div id="offline-tenders-error">
            {#if errors.tenders}<Field.Error message={errors.tenders} />{/if}
          </div>
        </fieldset>
        <div class="grid gap-5 pt-4 sm:grid-cols-2">
          <Field.Root invalid={!!errors.cashPerPeriod} disabled={!d.enabled}>
            <Field.Label>Per device, per outage</Field.Label>
            <MoneyInput bind:value={form.draft.cashPerPeriod} {currency} />
            <Field.Description
              >All payments taken offline on one device add up to this.</Field.Description
            >
            <Field.Error message={errors.cashPerPeriod} />
          </Field.Root>
          <Field.Root invalid={!!errors.upiPerTxn} disabled={!d.enabled}>
            <Field.Label>Largest UPI payment</Field.Label>
            <MoneyInput bind:value={form.draft.upiPerTxn} {currency} />
            <Field.Description
              >One UPI payment recorded offline, before it is checked.</Field.Description
            >
            <Field.Error message={errors.upiPerTxn} />
          </Field.Root>
        </div>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="offline-approvals"
    title="Manager approvals offline"
    description="Staff can give up to {STAFF_PCT}% off on their own. Above that, a manager approves on the till with their own device PIN, within these limits. The same approval covers voiding a line the kitchen already has, cancelling such an order, and a payment over the till’s offline limit. Anything beyond these limits waits for the connection."
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={3} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label="Largest discount" value="{form.draft.approveMaxPct}% of the order" />
        <ReadOnlyRow label="Per order" value={money(form.draft.approveMaxPerOrder)} />
        <ReadOnlyRow label="Per device, per outage" value={money(form.draft.approvePerPeriod)} />
      </div>
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else}
      {@const d = form.draft}
      <div class="grid gap-5 sm:grid-cols-3">
        <Field.Root invalid={!!errors.approveMaxPct} disabled={!d.enabled}>
          <Field.Label>Largest discount (%)</Field.Label>
          <Input bind:value={form.draft.approveMaxPct} inputmode="decimal" class="tabular-nums" />
          <Field.Description>Of the order, before tax.</Field.Description>
          <Field.Error message={errors.approveMaxPct} />
        </Field.Root>
        <Field.Root invalid={!!errors.approveMaxPerOrder} disabled={!d.enabled}>
          <Field.Label>Per order</Field.Label>
          <MoneyInput bind:value={form.draft.approveMaxPerOrder} {currency} />
          <Field.Description>Discount above {STAFF_PCT}% on one order.</Field.Description>
          <Field.Error message={errors.approveMaxPerOrder} />
        </Field.Root>
        <Field.Root invalid={!!errors.approvePerPeriod} disabled={!d.enabled}>
          <Field.Label>Per device, per outage</Field.Label>
          <MoneyInput bind:value={form.draft.approvePerPeriod} {currency} />
          <Field.Description>All approved discounts on one device.</Field.Description>
          <Field.Error message={errors.approvePerPeriod} />
        </Field.Root>
      </div>
      {#if approvalsOff}
        <p class="text-sm text-muted-foreground">
          A limit of 0 turns offline approvals off: nothing above {STAFF_PCT}% offline.
        </p>
      {/if}
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
