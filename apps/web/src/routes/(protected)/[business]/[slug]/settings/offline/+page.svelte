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
  import {
    Checkbox,
    ErrorState,
    FormSkeleton,
    Icon,
    Input,
    MoneyInput,
    PageHeader,
    Select,
    SettingRow,
    SettingsGroup,
    Switch,
    moneyText,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { businessVertical } from '$lib/i18n/vertical';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { OWNERS_ONLY } from '$lib/settings/access';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Offline (OFF-02b API, OFF-02c page; offline-write-brief §6.4,
   * §8.1, §9, §18.1): whether this business's shared devices (tills, kitchen
   * screens, waiter phones in the app) may keep working when the internet is
   * down, for how long, and within which caps. Owners change it; managers
   * read it, because the caps bound what they may approve offline. Every
   * shared device picks the change up with its next grant (on its next
   * online start, or within the hour). Saved with the section version
   * (409 SETTINGS_CONFLICT) and audited.
   *
   * UI-4f: Settings-form archetype. A "What happens" box repeats the saved
   * limits; the window, payments and approvals show only while offline
   * selling is on. Managers see the same rows with the values as text. The
   * approvals help is one sentence, with what else it covers in a footnote
   * (no kitchen words outside restaurants). Behaviour is unchanged.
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
  /** Whole amounts in sentences ("₹50,000", not "₹50,000.00"). */
  const plain = (v: string | number) =>
    moneyText(String(v), currency, { compactFrom: Infinity })?.short ?? money(v);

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

  const vertical = $derived(businessVertical());

  // ── "What happens": the saved rules as plain sentences ────────────────
  const summary = $derived.by(() => {
    const s = form.baseline;
    if (!s) return [];
    if (!s.enabled) return []; // Off: the switch says so; nothing to repeat.
    const lines = [
      m.settings_u4o_off_sum_window({ vertical, window: dayLabel(Number(s.windowHours)) }),
    ];
    if (s.tenders.length > 0) {
      const tenders = s.tenders
        .map((t) => tenderLabel(t))
        .reduce((first, second) => m.settings_list_and({ first, second }));
      lines.push(m.settings_u4o_off_sum_pay({ tenders, amount: plain(s.cashPerPeriod) }));
    }
    const off =
      Number(s.approveMaxPct) === 0 ||
      Number(s.approveMaxPerOrder) === 0 ||
      Number(s.approvePerPeriod) === 0;
    lines.push(
      off
        ? m.settings_off_zero_off({ pct: STAFF_PCT })
        : m.settings_u4o_off_sum_approve({
            pct: s.approveMaxPct,
            order: plain(s.approveMaxPerOrder),
            outage: plain(s.approvePerPeriod),
          }),
    );
    return lines;
  });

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

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_rail_offline()}
    description={m.settings_u4o_off_lead({ vertical })}
  />

  {#if settings.isError && !settings.data}
    <ErrorState
      level={3}
      title={m.settings_section_error_title({ what: m.settings_off_noun() })}
      message={m.settings_section_error_body({
        message: toPresentedError(settings.error).message,
      })}
      onRetry={() => settings.refetch()}
      retrying={settings.isFetching}
      class="items-start text-left"
    />
  {:else if !form.loaded || !form.draft}
    <FormSkeleton rows={6} toggles />
  {:else}
    {@const d = form.draft}
    {@const ro = !form.editable}
    {#if ro}<ReadOnlyNote text={OWNERS_ONLY} />{/if}
    <ConflictAlert {form} />

    {#if summary.length > 0}
      <section
        aria-labelledby="offline-summary"
        class="rounded-2xl border bg-card px-5 py-4"
        data-testid="offline-summary"
      >
        <h2 id="offline-summary" class="text-sm font-semibold text-foreground">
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
    {/if}

    <div class="flex flex-col gap-8">
      <SettingsGroup
        id="offline-selling"
        title={m.settings_off_selling()}
        description={m.settings_off_selling_desc()}
      >
        <SettingRow
          label={m.settings_off_allow()}
          description={d.enabled ? m.settings_off_allow_on() : m.settings_off_allow_off()}
        >
          {#snippet control()}
            {#if ro}
              <span class="block text-right text-sm text-foreground"
                >{d.enabled ? m.settings_on() : m.settings_off()}</span
              >
            {:else}
              <Switch bind:checked={() => d.enabled, (v) => (form.draft = { ...d, enabled: v })} />
            {/if}
          {/snippet}
        </SettingRow>
        {#if d.enabled}
          <SettingRow
            indent
            label={m.settings_off_window()}
            description={m.settings_off_window_hint()}
            error={errors.windowHours}
          >
            {#snippet control()}
              {#if ro}
                <span class="block text-right text-sm text-foreground"
                  >{dayLabel(Number(d.windowHours))}</span
                >
              {:else}
                <Select
                  value={d.windowHours}
                  options={windowOptions}
                  onValueChange={(v) => (form.draft = { ...d, windowHours: v })}
                  class="w-56"
                />
              {/if}
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>

      {#if d.enabled}
        <SettingsGroup
          id="offline-payments"
          title={m.settings_off_payments()}
          description={m.settings_off_payments_desc()}
        >
          {#if ro}
            <SettingRow label={m.settings_off_ways()}>
              {#snippet control()}
                <span class="block text-right text-sm text-foreground"
                  >{d.tenders.map(tenderLabel).join(', ') || m.common_none()}</span
                >
              {/snippet}
            </SettingRow>
          {:else}
            {#each OFFLINE_TENDERS as t (t)}
              <SettingRow label={tenderLabel(t)}>
                {#snippet control()}
                  <span class="flex size-10 items-center justify-center">
                    <Checkbox
                      checked={d.tenders.includes(t)}
                      onCheckedChange={(v) => toggleTender(t, v === true)}
                    />
                  </span>
                {/snippet}
              </SettingRow>
            {/each}
          {/if}
          <SettingRow
            label={m.settings_off_per_outage()}
            description={m.settings_off_per_outage_hint()}
            error={errors.cashPerPeriod}
          >
            {#snippet control()}
              {#if ro}
                <span class="block text-right text-sm text-foreground tabular-nums"
                  >{money(d.cashPerPeriod)}</span
                >
              {:else}
                <MoneyInput bind:value={form.draft!.cashPerPeriod} {currency} class="w-36" />
              {/if}
            {/snippet}
          </SettingRow>
          {#if d.tenders.includes('upi_unverified')}
            <SettingRow
              indent
              label={m.settings_off_upi_max()}
              description={m.settings_off_upi_hint()}
              error={errors.upiPerTxn}
            >
              {#snippet control()}
                {#if ro}
                  <span class="block text-right text-sm text-foreground tabular-nums"
                    >{money(d.upiPerTxn)}</span
                  >
                {:else}
                  <MoneyInput bind:value={form.draft!.upiPerTxn} {currency} class="w-36" />
                {/if}
              {/snippet}
            </SettingRow>
          {/if}
          {#snippet footnote()}
            {#if errors.tenders}
              <p class="text-sm font-medium text-destructive" role="alert">{errors.tenders}</p>
            {/if}
          {/snippet}
        </SettingsGroup>

        <SettingsGroup
          id="offline-approvals"
          title={m.settings_off_approvals()}
          description={m.settings_u4o_off_approvals_desc({ pct: STAFF_PCT })}
        >
          <SettingRow
            label={m.settings_off_max_discount_pct()}
            description={m.settings_off_before_tax()}
            error={errors.approveMaxPct}
          >
            {#snippet control()}
              {#if ro}
                <span class="block text-right text-sm text-foreground tabular-nums"
                  >{m.settings_off_pct_of_order({ pct: d.approveMaxPct })}</span
                >
              {:else}
                <span class="flex items-center gap-2">
                  <Input
                    bind:value={form.draft!.approveMaxPct}
                    inputmode="decimal"
                    class="w-20 text-right tabular-nums"
                  />
                  <span class="text-sm text-muted-foreground" aria-hidden="true">%</span>
                </span>
              {/if}
            {/snippet}
          </SettingRow>
          <SettingRow
            label={m.settings_off_per_order()}
            description={m.settings_off_per_order_hint({ pct: STAFF_PCT })}
            error={errors.approveMaxPerOrder}
          >
            {#snippet control()}
              {#if ro}
                <span class="block text-right text-sm text-foreground tabular-nums"
                  >{money(d.approveMaxPerOrder)}</span
                >
              {:else}
                <MoneyInput bind:value={form.draft!.approveMaxPerOrder} {currency} class="w-36" />
              {/if}
            {/snippet}
          </SettingRow>
          <SettingRow
            label={m.settings_off_per_outage()}
            description={m.settings_off_per_outage_disc_hint()}
            error={errors.approvePerPeriod}
          >
            {#snippet control()}
              {#if ro}
                <span class="block text-right text-sm text-foreground tabular-nums"
                  >{money(d.approvePerPeriod)}</span
                >
              {:else}
                <MoneyInput bind:value={form.draft!.approvePerPeriod} {currency} class="w-36" />
              {/if}
            {/snippet}
          </SettingRow>
          {#snippet footnote()}
            {#if approvalsOff}{m.settings_off_zero_off({ pct: STAFF_PCT })}
            {/if}{m.settings_u4o_off_approvals_note({ vertical })}
          {/snippet}
        </SettingsGroup>
      {/if}
    </div>

    <SettingsSave {forms} />
  {/if}
</div>
