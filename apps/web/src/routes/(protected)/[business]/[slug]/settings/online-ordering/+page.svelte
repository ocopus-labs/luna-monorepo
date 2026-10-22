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
    Field,
    Icon,
    Input,
    MoneyInput,
    QrCode,
    RadioGroup,
    Switch,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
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
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import { onlineMethodLabel, readinessText } from '$lib/settings/money-labels';
  import { downloadQrPng } from '$lib/settings/online/qr-png';
  import RateInEffect from '$lib/settings/RateInEffect.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Online store (PRD 16 §5.10, settings-brief §4.8): the takeaway
   * storefront. A failed load shows the error and no form, never defaults
   * (SET-FR-39). Delivery has its own page (Settings › Delivery, CX6) and
   * is never sent from here. Phone
   * verification is not rendered (SMS deferred). `online` needs a ready
   * gateway (SET-FR-41, BE-SET-04).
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
        if (d.enabled && !d.acceptsTakeaway) e.acceptsTakeaway = m.settings_online_err_takeaway();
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
  const METHOD_HINT: Record<OnlinePaymentMethod, () => string> = {
    cash: m.settings_online_hint_cash,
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

<PageHeader title={m.settings_rail_online_ordering()} lead={m.settings_online_lead()} />

{#if storedOnlineBroken && readiness.data}
  <div class="mb-6" data-testid="readiness-strip">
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

{#if store.isError}
  <SectionError
    what={m.settings_online_noun()}
    message={toPresentedError(store.error).message}
    onRetry={() => store.refetch()}
    retrying={store.isFetching}
  />
{:else if !form.loaded || !form.draft}
  <FormSkeleton rows={5} toggles />
{:else}
  {@const d = form.draft}
  {@const ro = !form.editable}
  <SettingsBlock
    id="store"
    title={m.settings_online_store()}
    description={m.settings_online_store_desc()}
  >
    <ConflictAlert {form} />
    <ul class="flex flex-col divide-y border-y">
      <li class="py-4">
        <Field.Root
          orientation="horizontal"
          disabled={ro}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_online_take_orders()}</Field.Label>
            <Field.Description>
              {d.enabled ? m.settings_online_open_desc() : m.settings_online_closed_desc()}
            </Field.Description>
          </div>
          <Switch bind:checked={d.enabled} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
      <li class="py-4">
        <Field.Root
          orientation="horizontal"
          invalid={!!fe.acceptsTakeaway}
          disabled={ro}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_online_takeaway()}</Field.Label>
            <Field.Description>{m.settings_online_takeaway_desc()}</Field.Description>
            <Field.Error message={fe.acceptsTakeaway} />
          </div>
          <Switch bind:checked={d.acceptsTakeaway} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
    </ul>

    <Field.Root disabled={ro}>
      <Field.Label>{m.settings_online_sign_in()}</Field.Label>
      <RadioGroup
        options={authOptions}
        bind:value={
          () => (d.authEnabled ? 'google' : 'guest'), (v) => (d.authEnabled = v === 'google')
        }
        disabled={ro}
      />
    </Field.Root>

    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root invalid={!!fe.minOrderAmount} disabled={ro}>
        <Field.Label>{m.settings_online_min_order()}</Field.Label>
        <MoneyInput bind:value={d.minOrderAmount} currency={ws.currency} disabled={ro} />
        <Field.Description>{m.settings_online_min_hint()}</Field.Description>
        <Field.Error message={fe.minOrderAmount} />
      </Field.Root>
      <Field.Root invalid={!!fe.estimatedPrepTime} disabled={ro}>
        <Field.Label>{m.settings_online_prep()}</Field.Label>
        <Input bind:value={d.estimatedPrepTime} inputmode="numeric" maxlength={3} disabled={ro} />
        <Field.Description>{m.settings_online_prep_hint()}</Field.Description>
        <Field.Error message={fe.estimatedPrepTime} />
      </Field.Root>
    </div>
    {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  </SettingsBlock>

  <SettingsBlock
    id="payments"
    title={m.settings_rail_payment_methods()}
    description={m.settings_online_methods_desc()}
  >
    <fieldset aria-describedby={fe.methods ? 'online-methods-error' : undefined}>
      <legend class="sr-only">{m.settings_rail_payment_methods()}</legend>
      <ul class="flex flex-col divide-y border-y">
        {#each ONLINE_PAYMENT_METHODS as method (method)}
          {@const blocked = method === 'online' && !gatewayReady && !d.methods.includes('online')}
          <li class="py-4">
            <Field.Root
              orientation="horizontal"
              disabled={ro || blocked}
              class="flex-nowrap items-start gap-3"
            >
              <Checkbox
                checked={d.methods.includes(method)}
                onCheckedChange={(v) => setMethod(method, v === true)}
                disabled={ro || blocked}
                class="mt-0.5"
              />
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label>{onlineMethodLabel(method)}</Field.Label>
                <Field.Description>{METHOD_HINT[method]()}</Field.Description>
                {#if method === 'online' && !gatewayReady && readiness.data}
                  <p class="text-sm text-warning-soft-foreground" data-testid="online-blocked">
                    {readiness.data.status === 'webhook_secret_missing'
                      ? m.settings_online_webhook_missing()
                      : m.settings_online_no_gateway()}
                    <a
                      href="{ws.base}/payments/credentials"
                      class="text-primary underline underline-offset-4"
                      >{m.settings_rail_credentials()}</a
                    >
                  </p>
                {/if}
              </div>
            </Field.Root>
          </li>
        {/each}
      </ul>
    </fieldset>
    {#if fe.methods}<p
        id="online-methods-error"
        class="text-sm font-medium text-destructive"
        role="alert"
      >
        {fe.methods}
      </p>{/if}
  </SettingsBlock>

  <SettingsBlock
    id="pricing"
    title={m.settings_online_pricing()}
    description={m.settings_online_pricing_desc()}
  >
    <RateInEffect
      tax={tax.data ?? null}
      flatRate={business.data?.taxRate}
      href={access.sections.tax.read ? `${ws.base}/tax` : null}
    />
    <p class="text-sm text-muted-foreground">{m.settings_online_no_service()}</p>
  </SettingsBlock>

  <SettingsBlock
    id="share"
    title={m.settings_online_share()}
    description={m.settings_online_share_desc()}
  >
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
        {m.settings_online_open_store()} <span class="sr-only">{m.settings_new_tab()}</span>
      </Button>
    </div>
    <div class="flex flex-wrap items-end gap-4" bind:this={qrWrap}>
      <QrCode value={storeUrl} label={m.settings_online_qr_label({ name: ws.name })} size={152} />
      <Button variant="outline" size="sm" onclick={downloadQr}>
        <Icon name="download" size={16} />
        {m.settings_online_download()}
      </Button>
    </div>
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
