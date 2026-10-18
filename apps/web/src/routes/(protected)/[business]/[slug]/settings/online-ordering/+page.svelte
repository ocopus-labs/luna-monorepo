<script lang="ts">
  import {
    ApiError,
    readinessSentence,
    saveOnlineStore,
    settingsKeys,
    toPresentedError,
    type OnlineStoreSettings,
  } from '@ocopus/client-core';
  import {
    ONLINE_PAYMENT_METHODS,
    ONLINE_PAYMENT_METHOD_LABELS,
    type OnlinePaymentMethod,
  } from '@ocopus/domain/browser';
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
  import { downloadQrPng } from '$lib/settings/online/qr-png';
  import RateInEffect from '$lib/settings/RateInEffect.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Online store (PRD 16 §5.10, settings-brief §4.8): the takeaway
   * storefront. A failed load shows the error and no form, never defaults
   * (SET-FR-39). Delivery is deferred (D5): never shown, never sent. Phone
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
      label: 'Online store',
      seed: () => (store.data ? toDraft(store.data) : null),
      editable: () => access.sections['online-ordering'].write,
      validate: (d) => {
        const e: Record<string, string> = {};
        const min = d.minOrderAmount.trim() ? Number(d.minOrderAmount) : 0;
        if (!Number.isFinite(min) || min < 0 || min > 100000) e.minOrderAmount = 'Enter an amount up to 1,00,000.';
        const prep = Number(d.estimatedPrepTime);
        if (!Number.isInteger(prep) || prep < 1 || prep > 300) e.estimatedPrepTime = 'Enter whole minutes from 1 to 300.';
        if (d.enabled && !d.acceptsTakeaway) e.acceptsTakeaway = 'Turn on takeaway to open the store.';
        if (d.enabled && d.methods.length === 0) e.methods = 'Choose at least one way to pay.';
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

  function setMethod(m: OnlinePaymentMethod, on: boolean) {
    if (!form.draft) return;
    const current = form.draft.methods;
    form.draft.methods = ONLINE_PAYMENT_METHODS.filter((x) => (x === m ? on : current.includes(x)));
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
  const AUTH_OPTIONS = [
    { value: 'guest', label: 'Guest checkout', description: 'Customers give a name and phone number; no account.' },
    {
      value: 'google',
      label: 'Google sign-in',
      description: 'Customers sign in with Google so they can see past orders and reorder.',
    },
  ];
  const METHOD_HINT: Record<OnlinePaymentMethod, string> = {
    cash: 'Paid at the counter when the order is picked up.',
    online: 'Paid on the storefront through your payment gateway.',
    card: 'Card at the counter on pickup.',
  };
</script>

<svelte:head><title>Online store · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Online store"
  lead="Your own takeaway storefront: customers order ahead and pick up from the counter."
/>

{#if storedOnlineBroken && readiness.data}
  <div class="mb-6" data-testid="readiness-strip">
    <Alert tone="warning" title={readinessSentence(readiness.data.status)} role="alert">
      Pay online is on but no payment gateway is ready, so customers can't finish paying online.
      {#snippet actions()}
        <Button variant="outline" size="sm" href="{ws.base}/payments/credentials">Payment gateways</Button>
      {/snippet}
    </Alert>
  </div>
{/if}

{#if store.isError}
  <SectionError
    what="the online store settings"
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
    title="Store"
    description="Open the storefront and choose how customers check out."
  >
    <ConflictAlert {form} />
    <ul class="flex flex-col divide-y border-y">
      <li class="py-4">
        <Field.Root orientation="horizontal" disabled={ro} class="flex-nowrap items-start justify-between gap-6">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>Take online orders</Field.Label>
            <Field.Description>
              {d.enabled ? 'Open. Customers can order from your store link.' : 'Closed. The store link says you are not taking orders.'}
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
            <Field.Label>Takeaway</Field.Label>
            <Field.Description>Customers pick their order up from the counter.</Field.Description>
            <Field.Error message={fe.acceptsTakeaway} />
          </div>
          <Switch bind:checked={d.acceptsTakeaway} disabled={ro} class="mt-0.5" />
        </Field.Root>
      </li>
    </ul>

    <Field.Root disabled={ro}>
      <Field.Label>Customer sign-in</Field.Label>
      <RadioGroup
        options={AUTH_OPTIONS}
        bind:value={() => (d.authEnabled ? 'google' : 'guest'), (v) => (d.authEnabled = v === 'google')}
        disabled={ro}
      />
    </Field.Root>

    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root invalid={!!fe.minOrderAmount} disabled={ro}>
        <Field.Label>Minimum order</Field.Label>
        <MoneyInput bind:value={d.minOrderAmount} currency={ws.currency} disabled={ro} />
        <Field.Description>Leave empty for no minimum.</Field.Description>
        <Field.Error message={fe.minOrderAmount} />
      </Field.Root>
      <Field.Root invalid={!!fe.estimatedPrepTime} disabled={ro}>
        <Field.Label>Preparation time</Field.Label>
        <Input bind:value={d.estimatedPrepTime} inputmode="numeric" maxlength={3} disabled={ro} />
        <Field.Description>Minutes, shown to customers as the pickup estimate.</Field.Description>
        <Field.Error message={fe.estimatedPrepTime} />
      </Field.Root>
    </div>
    {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  </SettingsBlock>

  <SettingsBlock
    id="payments"
    title="Payment methods"
    description="How customers can pay for an online order."
  >
    <fieldset aria-describedby={fe.methods ? 'online-methods-error' : undefined}>
      <legend class="sr-only">Payment methods</legend>
    <ul class="flex flex-col divide-y border-y">
      {#each ONLINE_PAYMENT_METHODS as m (m)}
        {@const blocked = m === 'online' && !gatewayReady && !d.methods.includes('online')}
        <li class="py-4">
          <Field.Root orientation="horizontal" disabled={ro || blocked} class="flex-nowrap items-start gap-3">
            <Checkbox
              checked={d.methods.includes(m)}
              onCheckedChange={(v) => setMethod(m, v === true)}
              disabled={ro || blocked}
              class="mt-0.5"
            />
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label>{ONLINE_PAYMENT_METHOD_LABELS[m]}</Field.Label>
              <Field.Description>{METHOD_HINT[m]}</Field.Description>
              {#if m === 'online' && !gatewayReady && readiness.data}
                <p class="text-sm text-warning-soft-foreground" data-testid="online-blocked">
                  {readiness.data.status === 'webhook_secret_missing' ? 'Webhook secret missing' : 'No payment gateway ready'}.
                  <a href="{ws.base}/payments/credentials" class="text-primary underline underline-offset-4"
                    >Payment gateways</a
                  >
                </p>
              {/if}
            </div>
          </Field.Root>
        </li>
      {/each}
    </ul>
    </fieldset>
    {#if fe.methods}<p id="online-methods-error" class="text-sm font-medium text-destructive" role="alert">
        {fe.methods}
      </p>{/if}
  </SettingsBlock>

  <SettingsBlock
    id="pricing"
    title="Pricing"
    description="Online prices are your menu prices."
  >
    <RateInEffect
      tax={tax.data ?? null}
      flatRate={business.data?.taxRate}
      href={access.sections.tax.read ? `${ws.base}/tax` : null}
    />
    <p class="text-sm text-muted-foreground">Online orders carry no service charge.</p>
  </SettingsBlock>

  <SettingsBlock
    id="share"
    title="Share your store"
    description="Put the link on social profiles and the QR on flyers and the counter."
  >
    <code
      class="block w-full rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs break-all text-foreground"
      data-testid="store-url">{storeUrl}</code
    >
    <div class="flex flex-wrap items-center gap-2">
      <CopyButton value={storeUrl} label="Copy link" size="sm" variant="outline" />
      <Button variant="outline" size="sm" href={storeUrl} target="_blank" rel="noopener">
        <Icon name="arrow-up-right" size={16} /> Open store <span class="sr-only">(opens in a new tab)</span>
      </Button>
    </div>
    <div class="flex flex-wrap items-end gap-4" bind:this={qrWrap}>
      <QrCode value={storeUrl} label="QR code for {ws.name}'s online store" size={152} />
      <Button variant="outline" size="sm" onclick={downloadQr}>
        <Icon name="download" size={16} /> Download PNG
      </Button>
    </div>
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
