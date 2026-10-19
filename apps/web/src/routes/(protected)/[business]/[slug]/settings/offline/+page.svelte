<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
  const TENDER_LABELS: Record<OfflineTender, () => string> = {
    cash: m.settings_off_tender_cash,
    card_terminal: m.settings_off_tender_card,
    upi_unverified: m.settings_off_tender_upi,
  };
  const tenderLabel = (t: OfflineTender) => TENDER_LABELS[t]();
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
      label: m.settings_rail_offline,
      seed: () => (settings.data ? toDraft(settings.data) : null),
      editable: () => ws.access.sections.offline.write,
      validate: (d) => {
        const e: Record<string, string> = {};
        const w = Number(d.windowHours);
        if (!Number.isInteger(w) || w < B.windowHours.min || w > B.windowHours.max) {
          e.windowHours = m.settings_off_err_days({
            min: B.windowHours.min / 24,
            max: B.windowHours.max / 24,
          });
        }
        if (!inRange(d.cashPerPeriod, B.cashPerPeriod)) {
          e.cashPerPeriod = m.settings_off_err_amount({ amount: money(B.cashPerPeriod.max) });
        }
        if (!inRange(d.upiPerTxn, B.upiPerTxn)) {
          e.upiPerTxn = m.settings_off_err_amount({ amount: money(B.upiPerTxn.max) });
        }
        if (!inRange(d.approveMaxPct, B.approveMaxPct)) e.approveMaxPct = m.settings_off_err_pct();
        if (!inRange(d.approveMaxPerOrder, B.approveMaxPerOrder)) {
          e.approveMaxPerOrder = m.settings_off_err_amount({
            amount: money(B.approveMaxPerOrder.max),
          });
        }
        if (!inRange(d.approvePerPeriod, B.approvePerPeriod)) {
          e.approvePerPeriod = m.settings_off_err_amount({ amount: money(B.approvePerPeriod.max) });
        }
        if (d.enabled && d.tenders.length === 0) e.tenders = m.settings_off_err_tenders();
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
    h % 24 === 0 ? m.settings_off_days({ count: h / 24 }) : m.settings_off_hours({ count: h });
  const windowOptions = $derived.by(() => {
    const hours = [24, 48, 72, 96, 120];
    const current = Number(form.draft?.windowHours);
    if (Number.isInteger(current) && !hours.includes(current)) hours.push(current);
    return hours
      .sort((a, b) => a - b)
      .map((h) => ({
        value: String(h),
        label: h === 72 ? m.settings_off_recommended({ label: dayLabel(h) }) : dayLabel(h),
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

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_offline(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_offline()} lead={m.settings_off_lead()} />

{#if settings.isError}
  <SectionError
    what={m.settings_off_noun()}
    message={toPresentedError(settings.error).message}
    onRetry={() => settings.refetch()}
    retrying={settings.isFetching}
  />
{:else}
  <SettingsBlock
    id="offline-selling"
    title={m.settings_off_selling()}
    description={m.settings_off_selling_desc()}
  >
    {#snippet aside()}
      {#if form.draft}
        <StatusBadge
          tone={form.draft.enabled ? 'success' : 'neutral'}
          label={form.draft.enabled ? m.settings_on() : m.settings_off()}
        />
      {/if}
    {/snippet}
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={2} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label={m.settings_off_selling()}
          value={form.draft.enabled ? m.settings_on() : m.settings_off()}
        />
        <ReadOnlyRow
          label={m.settings_off_window()}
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
              >{m.settings_off_allow()}</Field.Label
            >
            <Field.Description>
              {d.enabled ? m.settings_off_allow_on() : m.settings_off_allow_off()}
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
              >{m.settings_off_window()}</Field.Label
            >
            <Field.Description>
              {m.settings_off_window_hint()}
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
    title={m.settings_off_payments()}
    description={m.settings_off_payments_desc()}
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={3} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label={m.settings_off_ways()}
          value={form.draft.tenders.map(tenderLabel).join(', ') || m.common_none()}
        />
        <ReadOnlyRow label={m.settings_off_per_outage()} value={money(form.draft.cashPerPeriod)} />
        <ReadOnlyRow label={m.settings_off_upi_max()} value={money(form.draft.upiPerTxn)} />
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
          <legend class="mb-2 text-sm font-medium text-foreground">{m.settings_off_ways()}</legend>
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
              <Field.Label class="text-sm font-normal text-foreground">{tenderLabel(t)}</Field.Label
              >
            </Field.Root>
          {/each}
          <div id="offline-tenders-error">
            {#if errors.tenders}<Field.Error message={errors.tenders} />{/if}
          </div>
        </fieldset>
        <div class="grid gap-5 pt-4 sm:grid-cols-2">
          <Field.Root invalid={!!errors.cashPerPeriod} disabled={!d.enabled}>
            <Field.Label>{m.settings_off_per_outage()}</Field.Label>
            <MoneyInput bind:value={form.draft.cashPerPeriod} {currency} />
            <Field.Description>{m.settings_off_per_outage_hint()}</Field.Description>
            <Field.Error message={errors.cashPerPeriod} />
          </Field.Root>
          <Field.Root invalid={!!errors.upiPerTxn} disabled={!d.enabled}>
            <Field.Label>{m.settings_off_upi_max()}</Field.Label>
            <MoneyInput bind:value={form.draft.upiPerTxn} {currency} />
            <Field.Description>{m.settings_off_upi_hint()}</Field.Description>
            <Field.Error message={errors.upiPerTxn} />
          </Field.Root>
        </div>
      </div>
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="offline-approvals"
    title={m.settings_off_approvals()}
    description={m.settings_off_approvals_desc({ pct: STAFF_PCT })}
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={3} />
    {:else if !form.editable}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow
          label={m.settings_off_max_discount()}
          value={m.settings_off_pct_of_order({ pct: form.draft.approveMaxPct })}
        />
        <ReadOnlyRow
          label={m.settings_off_per_order()}
          value={money(form.draft.approveMaxPerOrder)}
        />
        <ReadOnlyRow
          label={m.settings_off_per_outage()}
          value={money(form.draft.approvePerPeriod)}
        />
      </div>
      <ReadOnlyNote text={OWNERS_ONLY} />
    {:else}
      {@const d = form.draft}
      <div class="grid gap-5 sm:grid-cols-3">
        <Field.Root invalid={!!errors.approveMaxPct} disabled={!d.enabled}>
          <Field.Label>{m.settings_off_max_discount_pct()}</Field.Label>
          <Input bind:value={form.draft.approveMaxPct} inputmode="decimal" class="tabular-nums" />
          <Field.Description>{m.settings_off_before_tax()}</Field.Description>
          <Field.Error message={errors.approveMaxPct} />
        </Field.Root>
        <Field.Root invalid={!!errors.approveMaxPerOrder} disabled={!d.enabled}>
          <Field.Label>{m.settings_off_per_order()}</Field.Label>
          <MoneyInput bind:value={form.draft.approveMaxPerOrder} {currency} />
          <Field.Description>{m.settings_off_per_order_hint({ pct: STAFF_PCT })}</Field.Description>
          <Field.Error message={errors.approveMaxPerOrder} />
        </Field.Root>
        <Field.Root invalid={!!errors.approvePerPeriod} disabled={!d.enabled}>
          <Field.Label>{m.settings_off_per_outage()}</Field.Label>
          <MoneyInput bind:value={form.draft.approvePerPeriod} {currency} />
          <Field.Description>{m.settings_off_per_outage_disc_hint()}</Field.Description>
          <Field.Error message={errors.approvePerPeriod} />
        </Field.Root>
      </div>
      {#if approvalsOff}
        <p class="text-sm text-muted-foreground">
          {m.settings_off_zero_off({ pct: STAFF_PCT })}
        </p>
      {/if}
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
