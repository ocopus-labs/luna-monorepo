<script lang="ts">
  import {
    ApiError,
    fetchQrOrdering,
    fetchUpiSettingsView,
    fetchUpiTestQr,
    formatMoney,
    saveQrOrdering,
    saveUpiSettingsView,
    settingsKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { UPI_VPA_PATTERN } from '@ocopus/domain';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Field, Icon, Input, MoneyInput, Switch } from '@ocopus/ui';
  import type { Snippet } from 'svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { readinessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › UPI and QR ordering (PRD 16 §5.5, settings-brief §4.6): two
   * independent sections with their own loads and saves, so a UPI failure
   * never blocks QR ordering (SET-FR-15). QR anti-abuse rules from the
   * online-ordering brief §7.1. No service charge on QR orders (D4).
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const access = $derived(ws.access);
  const readiness = readinessQuery(ws);
  const forms = new PageForms();

  const upiQuery = createQuery(() => ({
    queryKey: settingsKeys.upi(ws.businessId),
    queryFn: () => fetchUpiSettingsView(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const qrQuery = createQuery(() => ({
    queryKey: settingsKeys.qrOrdering(ws.businessId),
    queryFn: () => fetchQrOrdering(ws.client, ws.businessId),
    staleTime: 0,
    enabled: ws.access.qrOrdering.read,
  }));

  const refreshReadiness = () =>
    ws.queryClient.invalidateQueries({ queryKey: settingsKeys.readiness(ws.businessId) });

  interface Upi {
    enabled: boolean;
    vpa: string;
    merchantName: string;
  }
  const upi = forms.add(
    new SectionForm<Upi>({
      label: 'UPI',
      seed: () =>
        upiQuery.data
          ? { enabled: upiQuery.data.enabled, vpa: upiQuery.data.vpa, merchantName: upiQuery.data.merchantName }
          : null,
      editable: () => access.sections.payments.write,
      validate: (d) => {
        const e: Record<string, string> = {};
        const vpa = d.vpa.trim();
        if (d.enabled && !vpa) e.vpa = 'Enter your UPI ID to turn UPI on.';
        else if (vpa && !UPI_VPA_PATTERN.test(vpa)) e.vpa = 'Enter a UPI ID like yourshop@okhdfcbank.';
        if (d.merchantName.length > 50) e.merchantName = 'Keep it to 50 characters.';
        return e;
      },
      save: async (d) => {
        const saved = await saveUpiSettingsView(ws.client, ws.businessId, {
          enabled: d.enabled,
          ...(d.vpa.trim() ? { vpa: d.vpa.trim() } : {}),
          merchantName: d.merchantName.trim(),
          expectedVersion: upiQuery.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(settingsKeys.upi(ws.businessId), saved);
        testQr = null;
        await refreshReadiness();
        return { enabled: saved.enabled, vpa: saved.vpa, merchantName: saved.merchantName };
      },
      refetch: () => upiQuery.refetch(),
    }),
  );

  interface Qr {
    selfOrderEnabled: boolean;
    qrRequireSeated: boolean;
    qrTablePin: boolean;
    /** '' = off. */
    prepayAbove: string;
    requirePrepayment: boolean;
  }
  const qr = forms.add(
    new SectionForm<Qr>({
      label: 'QR ordering',
      seed: () =>
        qrQuery.data
          ? {
              selfOrderEnabled: qrQuery.data.selfOrderEnabled,
              qrRequireSeated: qrQuery.data.qrRequireSeated,
              qrTablePin: qrQuery.data.qrTablePin,
              prepayAbove: qrQuery.data.qrPrepayAbove === null ? '' : String(qrQuery.data.qrPrepayAbove),
              requirePrepayment: qrQuery.data.requirePrepayment,
            }
          : null,
      editable: () => access.qrOrdering.write,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (d.prepayAbove.trim()) {
          const n = Number(d.prepayAbove);
          if (!Number.isFinite(n) || n < 0 || n > 1000000) e.prepayAbove = 'Enter an amount up to 10,00,000.';
        }
        return e;
      },
      save: async (d) => {
        const above = d.prepayAbove.trim() ? Number(d.prepayAbove) : null;
        const saved = await saveQrOrdering(ws.client, ws.businessId, {
          selfOrderEnabled: d.selfOrderEnabled,
          qrRequireSeated: d.qrRequireSeated,
          qrTablePin: d.qrTablePin,
          qrPrepayAbove: above,
          requirePrepayment: d.requirePrepayment,
          expectedVersion: qrQuery.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(settingsKeys.qrOrdering(ws.businessId), saved);
        return {
          selfOrderEnabled: saved.selfOrderEnabled,
          qrRequireSeated: saved.qrRequireSeated,
          qrTablePin: saved.qrTablePin,
          prepayAbove: saved.qrPrepayAbove === null ? '' : String(saved.qrPrepayAbove),
          requirePrepayment: saved.requirePrepayment,
        };
      },
      refetch: () => qrQuery.refetch(),
      fieldFor: (error: ApiError) => (error.code === 'PAYMENT_PATH_REQUIRED' ? 'requirePrepayment' : null),
    }),
  );

  // The QR payment path (BE-SET-04): UPI with an id, or the platform checkout.
  const path = $derived(readiness.data?.qrPaymentPath ?? upiQuery.data?.enabled === true);
  const upiOnlyPath = $derived(!!readiness.data?.upi.ready && !readiness.data?.qrCheckout);
  const asksPrepayment = $derived(!!qr.draft && (qr.draft.requirePrepayment || !!qr.draft.prepayAbove.trim()));

  let testQr = $state<string | null>(null);
  let testBusy = $state(false);
  let testError = $state<string | null>(null);
  async function showTestQr() {
    testBusy = true;
    testError = null;
    try {
      testQr = (await fetchUpiTestQr(ws.client, ws.businessId)) || null;
      if (!testQr) testError = 'The test QR could not be drawn.';
    } catch (error) {
      testError = toPresentedError(error).message;
    } finally {
      testBusy = false;
    }
  }

  const ue = $derived(upi.visibleErrors);
  const qe = $derived(qr.visibleErrors);
</script>

<svelte:head><title>UPI and QR ordering · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

{#snippet toggle(label: string, description: string, checked: boolean, set: (v: boolean) => void, disabled = false, extra?: Snippet)}
  <li class="py-4">
    <Field.Root orientation="horizontal" {disabled} class="flex-nowrap items-start justify-between gap-6">
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label class="text-sm font-medium text-foreground">{label}</Field.Label>
        <Field.Description>{description}</Field.Description>
        {#if extra}{@render extra()}{/if}
      </div>
      <Switch bind:checked={() => checked, set} {disabled} class="mt-0.5" />
    </Field.Root>
  </li>
{/snippet}

<PageHeader
  title="UPI and QR ordering"
  lead="Collect UPI payments with your own UPI ID, and set the rules for ordering from a table QR."
/>

<SettingsBlock
  id="upi"
  title="UPI"
  description="Customers pay straight to your UPI ID from any UPI app; staff confirm the payment."
>
  {#if upiQuery.isError}
    <SectionError
      what="UPI settings"
      message={toPresentedError(upiQuery.error).message}
      onRetry={() => upiQuery.refetch()}
      retrying={upiQuery.isFetching}
    />
  {:else if !upi.loaded || !upi.draft}
    <FormSkeleton rows={3} />
  {:else}
    <ConflictAlert form={upi} />
    <ul class="flex flex-col divide-y border-y">
      {@render toggle(
        'Accept UPI',
        upi.draft.enabled ? 'On. The till and QR orders can show your UPI QR.' : 'Off. No UPI QR is shown.',
        upi.draft.enabled,
        (v) => (upi.draft!.enabled = v),
        !upi.editable,
      )}
    </ul>
    <Field.Root invalid={!!ue.vpa} disabled={!upi.editable}>
      <Field.Label>UPI ID</Field.Label>
      <Input
        bind:value={upi.draft.vpa}
        placeholder="yourshop@okhdfcbank"
        autocomplete="off"
        spellcheck="false"
        class="max-w-md"
        disabled={!upi.editable}
      />
      <Field.Description>The UPI ID payments go to. Check it with a {formatMoney('1.00', ws.currency)} test before turning UPI on.</Field.Description>
      <Field.Error message={ue.vpa} />
    </Field.Root>
    <Field.Root invalid={!!ue.merchantName} disabled={!upi.editable}>
      <Field.Label>Name shown to customers</Field.Label>
      <Input bind:value={upi.draft.merchantName} maxlength={50} class="max-w-md" disabled={!upi.editable} />
      <Field.Error message={ue.merchantName} />
    </Field.Root>
    {#if upiQuery.data?.enabled && upiQuery.data.vpa && !upi.dirty}
      <div class="flex flex-col items-start gap-3">
        {#if testQr}
          <figure class="flex flex-col items-start gap-2">
            <img src={testQr} alt="UPI test QR for {formatMoney('1.00', ws.currency)} to {upiQuery.data.vpa}" class="size-44 rounded-lg border" />
            <figcaption class="text-sm text-muted-foreground">
              Test amount {formatMoney('1.00', ws.currency)}. Scan it with your phone to check the UPI ID.
            </figcaption>
          </figure>
        {:else}
          <Button variant="outline" size="sm" loading={testBusy} onclick={showTestQr}>
            <Icon name="qr" size={16} /> Show test QR
          </Button>
        {/if}
        {#if testError}<p class="text-sm text-destructive" role="alert">{testError}</p>{/if}
      </div>
    {/if}
    {#if !upi.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  {/if}
</SettingsBlock>

<SettingsBlock
  id="qr-ordering"
  title="QR ordering"
  description="Rules for orders placed by scanning a table's QR code. QR orders carry no service charge."
>
  {#if !access.qrOrdering.read}
    <div class="flex flex-col items-start gap-3">
      <p class="text-sm leading-6 text-muted-foreground">
        QR ordering is turned off for this business.
      </p>
      {#if access.sections.features.read}
        <Button variant="outline" size="sm" href="{ws.base}/features">Open Features</Button>
      {/if}
    </div>
  {:else if qrQuery.isError}
    <SectionError
      what="QR ordering settings"
      message={toPresentedError(qrQuery.error).message}
      onRetry={() => qrQuery.refetch()}
      retrying={qrQuery.isFetching}
    />
  {:else if !qr.loaded || !qr.draft}
    <FormSkeleton rows={4} toggles />
  {:else}
    <ConflictAlert form={qr} />
    {#snippet prepayNote()}
      {#if !path}
        <p class="mt-1 text-sm text-warning-soft-foreground" data-testid="prepay-blocked">
          Prepayment needs UPI with your UPI ID, so customers can pay from their phone.
          <a href="#upi" class="text-primary underline underline-offset-4">Set up UPI</a>
        </p>
      {:else if upiOnlyPath && asksPrepayment}
        <p class="mt-1 text-sm text-muted-foreground">
          Customers self-report UPI payments; staff confirm or reject them on the order.
        </p>
      {/if}
      {#if qe.requirePrepayment}<p class="mt-1 text-sm text-destructive" role="alert">{qe.requirePrepayment}</p>{/if}
    {/snippet}
    <ul class="flex flex-col divide-y border-y">
      {@render toggle(
        'Take orders from table QRs',
        qr.draft.selfOrderEnabled
          ? 'On. Guests can order from the QR on their table.'
          : 'Off. Table QRs show the menu only.',
        qr.draft.selfOrderEnabled,
        (v) => (qr.draft!.selfOrderEnabled = v),
        !qr.editable,
      )}
      {@render toggle(
        'Only seated tables can order',
        'Only take QR orders once staff have seated the table. Off: guests can order straight away; you still approve every order.',
        qr.draft.qrRequireSeated,
        (v) => (qr.draft!.qrRequireSeated = v),
        !qr.editable,
      )}
      {@render toggle(
        'Ask for the table PIN',
        'A 4-digit PIN per table session, given by staff, once per phone.',
        qr.draft.qrTablePin,
        (v) => (qr.draft!.qrTablePin = v),
        !qr.editable,
      )}
      {@render toggle(
        'Pay before the kitchen starts',
        'Every QR order is paid first. Off: guests pay at the end, unless the order is over the amount below.',
        qr.draft.requirePrepayment,
        (v) => (qr.draft!.requirePrepayment = v),
        !qr.editable || (!path && !qr.draft.requirePrepayment),
        prepayNote,
      )}
    </ul>
    <Field.Root invalid={!!qe.prepayAbove} disabled={!qr.editable || (!path && !qr.draft.prepayAbove)}>
      <Field.Label>Prepay orders above</Field.Label>
      <MoneyInput
        bind:value={qr.draft.prepayAbove}
        currency={ws.currency}
        class="max-w-48"
        disabled={!qr.editable || (!path && !qr.draft.prepayAbove)}
      />
      <Field.Description>
        Leave empty to turn this off; 0 means every QR order. Staff can’t accept these until they’re paid.
      </Field.Description>
      <Field.Error message={qe.prepayAbove} />
    </Field.Root>
    {#if !qr.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  {/if}
</SettingsBlock>

<SaveBar {forms} />
