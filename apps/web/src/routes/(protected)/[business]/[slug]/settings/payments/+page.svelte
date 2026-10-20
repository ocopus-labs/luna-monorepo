<script lang="ts">
  import {
    fetchQrOrdering,
    fetchUpiSettingsView,
    fetchUpiTestQr,
    formatMoney,
    saveQrOrdering,
    saveUpiSettingsView,
    settingsKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { UPI_VPA_PATTERN } from '@ocopus/domain/browser';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Field, Icon, Input, Switch } from '@ocopus/ui';
  import type { Snippet } from 'svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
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
      label: m.settings_pay_upi,
      seed: () =>
        upiQuery.data
          ? {
              enabled: upiQuery.data.enabled,
              vpa: upiQuery.data.vpa,
              merchantName: upiQuery.data.merchantName,
            }
          : null,
      editable: () => access.sections.payments.write,
      validate: (d) => {
        const e: Record<string, string> = {};
        const vpa = d.vpa.trim();
        if (d.enabled && !vpa) e.vpa = m.settings_pay_err_vpa_required();
        else if (vpa && !UPI_VPA_PATTERN.test(vpa)) e.vpa = m.settings_pay_err_vpa();
        if (d.merchantName.length > 50) e.merchantName = m.settings_err_max_chars({ max: 50 });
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
    qrSkipApprovalAfterAccept: boolean;
    serviceRequestsEnabled: boolean;
  }
  // Table QR is paid at the end (qr-ordering-simple-brief): the two prepay
  // controls and their payment-path check are gone (WEB-QR-05).
  const qr = forms.add(
    new SectionForm<Qr>({
      label: m.settings_pay_qr,
      seed: () =>
        qrQuery.data
          ? {
              selfOrderEnabled: qrQuery.data.selfOrderEnabled,
              qrRequireSeated: qrQuery.data.qrRequireSeated,
              qrTablePin: qrQuery.data.qrTablePin,
              qrSkipApprovalAfterAccept: qrQuery.data.qrSkipApprovalAfterAccept,
              serviceRequestsEnabled: qrQuery.data.serviceRequestsEnabled,
            }
          : null,
      editable: () => access.qrOrdering.write,
      validate: () => ({}),
      save: async (d) => {
        const saved = await saveQrOrdering(ws.client, ws.businessId, {
          selfOrderEnabled: d.selfOrderEnabled,
          qrRequireSeated: d.qrRequireSeated,
          qrTablePin: d.qrTablePin,
          qrSkipApprovalAfterAccept: d.qrSkipApprovalAfterAccept,
          serviceRequestsEnabled: d.serviceRequestsEnabled,
          expectedVersion: qrQuery.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(settingsKeys.qrOrdering(ws.businessId), saved);
        return {
          selfOrderEnabled: saved.selfOrderEnabled,
          qrRequireSeated: saved.qrRequireSeated,
          qrTablePin: saved.qrTablePin,
          qrSkipApprovalAfterAccept: saved.qrSkipApprovalAfterAccept,
          serviceRequestsEnabled: saved.serviceRequestsEnabled,
        };
      },
      refetch: () => qrQuery.refetch(),
    }),
  );

  let testQr = $state<string | null>(null);
  let testBusy = $state(false);
  let testError = $state<string | null>(null);
  async function showTestQr() {
    testBusy = true;
    testError = null;
    try {
      testQr = (await fetchUpiTestQr(ws.client, ws.businessId)) || null;
      if (!testQr) testError = m.settings_pay_test_failed();
    } catch (error) {
      testError = toPresentedError(error).message;
    } finally {
      testBusy = false;
    }
  }

  const ue = $derived(upi.visibleErrors);
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_payments(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

{#snippet toggle(
  label: string,
  description: string,
  checked: boolean,
  set: (v: boolean) => void,
  disabled = false,
  extra?: Snippet,
)}
  <li class="py-4">
    <Field.Root
      orientation="horizontal"
      {disabled}
      class="flex-nowrap items-start justify-between gap-6"
    >
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label class="text-sm font-medium text-foreground">{label}</Field.Label>
        <Field.Description>{description}</Field.Description>
        {#if extra}{@render extra()}{/if}
      </div>
      <Switch bind:checked={() => checked, set} {disabled} class="mt-0.5" />
    </Field.Root>
  </li>
{/snippet}

<PageHeader title={m.settings_rail_payments()} lead={m.settings_pay_lead()} />

<SettingsBlock id="upi" title={m.settings_pay_upi()} description={m.settings_pay_upi_desc()}>
  {#if upiQuery.isError}
    <SectionError
      what={m.settings_pay_noun_upi()}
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
        m.settings_pay_accept(),
        upi.draft.enabled ? m.settings_pay_upi_on() : m.settings_pay_upi_off(),
        upi.draft.enabled,
        (v) => (upi.draft!.enabled = v),
        !upi.editable,
      )}
    </ul>
    <Field.Root invalid={!!ue.vpa} disabled={!upi.editable}>
      <Field.Label>{m.settings_pay_upi_id()}</Field.Label>
      <Input
        bind:value={upi.draft.vpa}
        placeholder="yourshop@okhdfcbank"
        autocomplete="off"
        spellcheck="false"
        class="max-w-md"
        disabled={!upi.editable}
      />
      <Field.Description
        >{m.settings_pay_upi_id_hint({
          amount: formatMoney('1.00', ws.currency),
        })}</Field.Description
      >
      <Field.Error message={ue.vpa} />
    </Field.Root>
    <Field.Root invalid={!!ue.merchantName} disabled={!upi.editable}>
      <Field.Label>{m.settings_pay_merchant()}</Field.Label>
      <Input
        bind:value={upi.draft.merchantName}
        maxlength={50}
        class="max-w-md"
        disabled={!upi.editable}
      />
      <Field.Error message={ue.merchantName} />
    </Field.Root>
    {#if upiQuery.data?.enabled && upiQuery.data.vpa && !upi.dirty}
      <div class="flex flex-col items-start gap-3">
        {#if testQr}
          <figure class="flex flex-col items-start gap-2">
            <img
              src={testQr}
              alt={m.settings_pay_test_qr_alt({
                amount: formatMoney('1.00', ws.currency),
                vpa: upiQuery.data.vpa,
              })}
              class="size-44 rounded-lg border"
            />
            <figcaption class="text-sm text-muted-foreground">
              {m.settings_pay_test_caption({ amount: formatMoney('1.00', ws.currency) })}
            </figcaption>
          </figure>
        {:else}
          <Button variant="outline" size="sm" loading={testBusy} onclick={showTestQr}>
            <Icon name="qr" size={16} />
            {m.settings_pay_show_test()}
          </Button>
        {/if}
        {#if testError}<p class="text-sm text-destructive" role="alert">{testError}</p>{/if}
      </div>
    {/if}
    {#if !upi.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  {/if}
</SettingsBlock>

<SettingsBlock id="qr-ordering" title={m.settings_pay_qr()} description={m.settings_pay_qr_desc()}>
  {#if !access.qrOrdering.read}
    <div class="flex flex-col items-start gap-3">
      <p class="text-sm leading-6 text-muted-foreground">
        {m.settings_pay_qr_off()}
      </p>
      {#if access.sections.features.read}
        <Button variant="outline" size="sm" href="{ws.base}/features"
          >{m.settings_pay_open_features()}</Button
        >
      {/if}
    </div>
  {:else if qrQuery.isError}
    <SectionError
      what={m.settings_pay_noun_qr()}
      message={toPresentedError(qrQuery.error).message}
      onRetry={() => qrQuery.refetch()}
      retrying={qrQuery.isFetching}
    />
  {:else if !qr.loaded || !qr.draft}
    <FormSkeleton rows={4} toggles />
  {:else}
    <ConflictAlert form={qr} />
    <ul class="flex flex-col divide-y border-y">
      {@render toggle(
        m.settings_pay_qr_take(),
        qr.draft.selfOrderEnabled ? m.settings_pay_qr_take_on() : m.settings_pay_qr_take_off(),
        qr.draft.selfOrderEnabled,
        (v) => (qr.draft!.selfOrderEnabled = v),
        !qr.editable,
      )}
      {@render toggle(
        m.settings_pay_qr_seated(),
        m.settings_pay_qr_seated_desc(),
        qr.draft.qrRequireSeated,
        (v) => (qr.draft!.qrRequireSeated = v),
        !qr.editable,
      )}
      {@render toggle(
        m.settings_pay_qr_pin(),
        m.settings_pay_qr_pin_desc(),
        qr.draft.qrTablePin,
        (v) => (qr.draft!.qrTablePin = v),
        !qr.editable,
      )}
      {@render toggle(
        m.settings_pay_qr_skip_approval(),
        m.settings_pay_qr_skip_approval_desc(),
        qr.draft.qrSkipApprovalAfterAccept,
        (v) => (qr.draft!.qrSkipApprovalAfterAccept = v),
        !qr.editable,
      )}
      {@render toggle(
        m.settings_pay_qr_call(),
        m.settings_pay_qr_call_desc(),
        qr.draft.serviceRequestsEnabled,
        (v) => (qr.draft!.serviceRequestsEnabled = v),
        !qr.editable,
      )}
    </ul>
    <p class="text-sm text-muted-foreground">
      {m.settings_pay_qr_footnote()}
    </p>
    {#if !qr.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  {/if}
</SettingsBlock>

<SaveBar {forms} />
