<script lang="ts">
  import {
    ApiError,
    saveOnlineStore,
    settingsKeys,
    toPresentedError,
    type OnlineStoreSettings,
  } from '@ocopus/client-core';
  import { ONLINE_PAYMENT_METHODS, type OnlinePaymentMethod } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Checkbox,
    CopyButton,
    ErrorState,
    FormSkeleton,
    Icon,
    Input,
    MoneyInput,
    PageHeader,
    QrCode,
    RadioGroup,
    SettingRow,
    SettingsGroup,
    Switch,
    moneyText,
    toast,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { businessVertical } from '$lib/i18n/vertical';
  import { absoluteGuestLink } from '$lib/guest-host';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import {
    businessQuery,
    onlineStoreQuery,
    readinessQuery,
    settingsWorkspace,
    taxQuery,
  } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import { onlineMethodLabel, readinessText } from '$lib/settings/money-labels';
  import { downloadQrPng } from '$lib/settings/online/qr-png';
  import RateInEffect from '$lib/settings/RateInEffect.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Online store (PRD 16 §5.10, settings-brief §4.8): the takeaway
   * storefront. A failed load shows the error and no form, never defaults
   * (SET-FR-39). Delivery has its own page (Settings › Delivery, CX6) and
   * is never sent from here. Phone
   * verification is not rendered (SMS deferred). `online` needs a ready
   * gateway (SET-FR-41, BE-SET-04).
   *
   * UI-4f: Settings-form archetype. A "What happens" box repeats the saved
   * rules; the store's own settings and payment methods show only while the
   * store is open. Words follow the vertical: a shop has pickup and product
   * prices, not a takeaway counter, preparation time or menu prices.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const access = $derived(ws.access);
  const store = onlineStoreQuery(ws);
  const readiness = readinessQuery(ws);
  const tax = taxQuery(ws);
  const business = businessQuery(ws);
  const forms = new PageForms();

  interface Draft {
    enabled: boolean;
    acceptsTakeaway: boolean;
    authEnabled: boolean;
    minOrderAmount: string;
    estimatedPrepTime: string;
    methods: OnlinePaymentMethod[];
  }
  const toDraft = (s: OnlineStoreSettings): Draft => ({
    enabled: s.enabled,
    acceptsTakeaway: s.acceptsTakeaway,
    authEnabled: s.authEnabled,
    minOrderAmount: s.minOrderAmount ? String(s.minOrderAmount) : '',
    estimatedPrepTime: String(s.estimatedPrepTime),
    methods: [...s.acceptedPaymentMethods],
  });

  const gatewayReady = $derived(readiness.data?.ready ?? false);

  const form = forms.add(
    new SectionForm<Draft>({
      label: m.settings_rail_online_ordering,
      seed: () => (store.data ? toDraft(store.data) : null),
      editable: () => access.sections['online-ordering'].write,
      validate: (d) => {
        const e: Record<string, string> = {};
        const min = d.minOrderAmount.trim() ? Number(d.minOrderAmount) : 0;
        if (!Number.isFinite(min) || min < 0 || min > 100000)
          e.minOrderAmount = m.settings_online_err_min();
        const prep = Number(d.estimatedPrepTime);
        if (!Number.isInteger(prep) || prep < 1 || prep > 300)
          e.estimatedPrepTime = m.settings_online_err_prep();
        if (d.enabled && !d.acceptsTakeaway)
          e.acceptsTakeaway = m.settings_u4o_online_err_takeaway({ vertical: businessVertical() });
        if (d.enabled && d.methods.length === 0) e.methods = m.settings_online_err_methods();
        return e;
      },
      save: async (d) => {
        const saved = await saveOnlineStore(ws.client, ws.businessId, {
          enabled: d.enabled,
          acceptsTakeaway: d.acceptsTakeaway,
          authEnabled: d.authEnabled,
          minOrderAmount: d.minOrderAmount.trim() ? Number(d.minOrderAmount) : 0,
          estimatedPrepTime: Number(d.estimatedPrepTime),
          acceptedPaymentMethods: d.methods,
          expectedVersion: store.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(settingsKeys.onlineStore(ws.businessId), saved);
        return toDraft(saved);
      },
      refetch: () => store.refetch(),
      fieldFor: (error: ApiError) =>
        error.code === 'PAYMENT_GATEWAY_NOT_READY' ? 'methods' : null,
    }),
  );

  function setMethod(method: OnlinePaymentMethod, on: boolean) {
    if (!form.draft) return;
    const current = form.draft.methods;
    form.draft.methods = ONLINE_PAYMENT_METHODS.filter((x) =>
      x === method ? on : current.includes(x),
    );
  }

  const storedOnlineBroken = $derived(
    !!store.data?.enabled &&
      store.data.acceptedPaymentMethods.includes('online') &&
      !!readiness.data &&
      !readiness.data.ready,
  );

  // On the guest domain when one is set (PR D1), else this origin as before.
  const storeUrl = $derived(absoluteGuestLink(`/order-online/${ws.slug}`));
  let qrWrap = $state<HTMLElement | null>(null);
  async function downloadQr() {
    const svg = qrWrap?.querySelector('svg');
    if (!svg) return;
    try {
      await downloadQrPng(svg, `${ws.slug}-online-ordering-qr.png`);
    } catch (error) {
      toast.error((error as Error).message);
    }
  }

  const fe = $derived(form.visibleErrors);
  const authOptions = $derived([
    {
      value: 'guest',
      label: m.settings_online_guest(),
      description: m.settings_online_guest_desc(),
    },
    {
      value: 'google',
      label: m.settings_online_google(),
      description: m.settings_online_google_desc(),
    },
  ]);
  const vertical = $derived(businessVertical());
  const money = (v: string) => moneyText(v, ws.currency, { compactFrom: Infinity })?.short ?? v;

  // ── "What happens": the saved rules as plain sentences ────────────────
  const summary = $derived.by(() => {
    const s = form.baseline;
    if (!s) return [];
    if (!s.enabled) return []; // Off: the switch says so; nothing to repeat.
    const lines: string[] = [m.settings_u4o_online_sum_open({ vertical })];
    lines.push(
      s.authEnabled ? m.settings_u4o_online_sum_google() : m.settings_u4o_online_sum_guest(),
    );
    if (s.methods.length > 0) {
      const methods = s.methods
        .map((x) => onlineMethodLabel(x).toLowerCase())
        .reduce((first, second) => m.settings_list_and({ first, second }));
      lines.push(m.settings_u4o_online_sum_pay({ methods }));
    }
    const min = Number(s.minOrderAmount || 0);
    lines.push(
      `${m.settings_u4o_online_sum_ready({ minutes: s.estimatedPrepTime })}${
        min > 0 ? ` ${m.settings_u4o_online_sum_min({ amount: money(s.minOrderAmount) })}` : ''
      }`,
    );
    return lines;
  });

  const METHOD_HINT: Record<OnlinePaymentMethod, () => string> = {
    cash: m.settings_online_hint_cash,
    upi: m.settings_online_hint_upi,
    online: m.settings_online_hint_online,
    card: m.settings_online_hint_card,
  };
</script>

<svelte:head
  ><title
    >{m.settings_head({
      section: m.settings_rail_online_ordering(),
      app: env.PUBLIC_APP_NAME,
    })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_rail_online_ordering()}
    description={m.settings_u4o_online_lead({ vertical })}
  />

  {#if storedOnlineBroken && readiness.data}
    <div data-testid="readiness-strip">
      <Alert tone="warning" title={readinessText(readiness.data.status)} role="alert">
        {m.settings_online_broken_body()}
        {#snippet actions()}
          <Button variant="outline" size="sm" href="{ws.base}/payments/credentials"
            >{m.settings_rail_credentials()}</Button
          >
        {/snippet}
      </Alert>
    </div>
  {/if}

  {#if store.isError && !store.data}
    <ErrorState
      level={3}
      title={m.settings_section_error_title({ what: m.settings_online_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(store.error).message })}
      onRetry={() => store.refetch()}
      retrying={store.isFetching}
      class="items-start text-left"
    />
  {:else if !form.loaded || !form.draft}
    <FormSkeleton rows={6} toggles />
  {:else}
    {@const d = form.draft}
    {@const ro = !form.editable}
    {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    <ConflictAlert {form} />

    {#if summary.length > 0}
      <section
        aria-labelledby="online-summary"
        class="rounded-2xl border bg-card px-5 py-4"
        data-testid="online-summary"
      >
        <h2 id="online-summary" class="text-sm font-semibold text-foreground">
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
        id="store"
        title={m.settings_online_store()}
        description={m.settings_online_store_desc()}
      >
        <SettingRow
          label={m.settings_online_take_orders()}
          description={d.enabled ? m.settings_online_open_desc() : m.settings_online_closed_desc()}
        >
          {#snippet control()}
            <Switch bind:checked={d.enabled} disabled={ro} />
          {/snippet}
        </SettingRow>
        {#if d.enabled}
          <SettingRow
            indent
            label={m.settings_u4o_online_takeaway({ vertical })}
            description={m.settings_u4o_online_takeaway_desc({ vertical })}
            error={fe.acceptsTakeaway}
          >
            {#snippet control()}
              <Switch bind:checked={d.acceptsTakeaway} disabled={ro} />
            {/snippet}
          </SettingRow>
          <SettingRow indent layout="stacked" label={m.settings_online_sign_in()}>
            {#snippet control()}
              <RadioGroup
                options={authOptions}
                bind:value={
                  () => (d.authEnabled ? 'google' : 'guest'),
                  (v) => (d.authEnabled = v === 'google')
                }
                disabled={ro}
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            label={m.settings_online_min_order()}
            description={m.settings_online_min_hint()}
            error={fe.minOrderAmount}
          >
            {#snippet control()}
              <MoneyInput
                bind:value={d.minOrderAmount}
                currency={ws.currency}
                disabled={ro}
                class="w-36"
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            label={m.settings_u4o_online_prep({ vertical })}
            description={m.settings_online_prep_hint()}
            error={fe.estimatedPrepTime}
          >
            {#snippet control()}
              <span class="flex items-center gap-2">
                <Input
                  bind:value={d.estimatedPrepTime}
                  inputmode="numeric"
                  maxlength={3}
                  disabled={ro}
                  class="w-20 text-right tabular-nums"
                />
                <span class="text-sm text-muted-foreground">{m.settings_u4o_unit_min()}</span>
              </span>
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>

      {#if d.enabled}
        <SettingsGroup
          id="payments"
          title={m.settings_rail_payment_methods()}
          description={m.settings_online_methods_desc()}
        >
          {#each ONLINE_PAYMENT_METHODS as method (method)}
            {@const blocked = method === 'online' && !gatewayReady && !d.methods.includes('online')}
            <SettingRow
              label={onlineMethodLabel(method)}
              description={METHOD_HINT[method]()}
              disabled={ro || blocked}
            >
              {#snippet control()}
                <span class="flex size-10 items-center justify-center">
                  <Checkbox
                    checked={d.methods.includes(method)}
                    onCheckedChange={(v) => setMethod(method, v === true)}
                    disabled={ro || blocked}
                  />
                </span>
              {/snippet}
            </SettingRow>
          {/each}
          {#snippet footnote()}
            {#if fe.methods}
              <p
                id="online-methods-error"
                class="text-sm font-medium text-destructive"
                role="alert"
              >
                {fe.methods}
              </p>
            {/if}
            {#if !gatewayReady && readiness.data}
              <p class="flex flex-wrap items-center gap-x-2" data-testid="online-blocked">
                <span
                  >{readiness.data.status === 'webhook_secret_missing'
                    ? m.settings_online_webhook_missing()
                    : m.settings_u4o_online_no_gateway()}</span
                >
                <a
                  href="{ws.base}/payments/credentials"
                  class="inline-flex min-h-10 items-center text-primary underline underline-offset-4"
                  >{m.settings_rail_credentials()}</a
                >
              </p>
            {/if}
          {/snippet}
        </SettingsGroup>
      {/if}

      <SettingsGroup
        id="pricing"
        title={m.settings_online_pricing()}
        description={m.settings_u4o_online_pricing_desc({ vertical })}
      >
        <div class="flex flex-col gap-2">
          <RateInEffect
            tax={tax.data ?? null}
            flatRate={business.data?.taxRate}
            href={access.sections.tax.read ? `${ws.base}/tax` : null}
          />
          <p class="text-sm text-muted-foreground">{m.settings_online_no_service()}</p>
        </div>
      </SettingsGroup>

      <SettingsGroup
        id="share"
        title={m.settings_online_share()}
        description={m.settings_online_share_desc()}
      >
        <SettingRow layout="stacked" label={m.settings_u4o_online_link()}>
          {#snippet control()}
            <div class="flex flex-col gap-3">
              <code
                class="block w-full rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs break-all text-foreground"
                data-testid="store-url">{storeUrl}</code
              >
              <div class="flex flex-wrap items-center gap-2">
                <CopyButton
                  value={storeUrl}
                  label={m.settings_online_copy_link()}
                  size="sm"
                  variant="outline"
                />
                <Button variant="outline" size="sm" href={storeUrl} target="_blank" rel="noopener">
                  <Icon name="arrow-up-right" size={16} />
                  {m.settings_online_open_store()}
                  <span class="sr-only">{m.settings_new_tab()}</span>
                </Button>
              </div>
            </div>
          {/snippet}
        </SettingRow>
        <SettingRow layout="stacked" label={m.settings_u4o_online_qr()}>
          {#snippet control()}
            <div class="flex flex-wrap items-end gap-4" bind:this={qrWrap}>
              <QrCode
                value={storeUrl}
                label={m.settings_online_qr_label({ name: ws.name })}
                size={152}
              />
              <Button variant="outline" size="sm" onclick={downloadQr}>
                <Icon name="download" size={16} />
                {m.settings_online_download()}
              </Button>
            </div>
          {/snippet}
        </SettingRow>
      </SettingsGroup>
    </div>

    <SettingsSave {forms} />
  {/if}
</div>
