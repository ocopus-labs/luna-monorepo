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
  import {
    Button,
    ErrorState,
    FormSkeleton,
    Icon,
    Input,
    PageHeader,
    SettingRow,
    SettingsGroup,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { businessVertical } from '$lib/i18n/vertical';
  import { MANAGERS_PLUS, paymentsLabel } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import PaymentLinks from '$lib/settings/payments/PaymentLinks.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › UPI and QR ordering (PRD 16 §5.5, settings-brief §4.6; UI-4f
   * Settings form): two independent groups with their own loads and saves,
   * so a UPI failure never blocks QR ordering (SET-FR-15). QR anti-abuse
   * rules from the online-ordering brief §7.1; no service charge on QR
   * orders (D4). Table QR exists only where the business can have it
   * (`ws.access.qrOrdering`): a shop sees "UPI payments" and no table block
   * (hidden, not relabelled); a restaurant without the feature is told
   * where to turn it on. The table rules show only while QR ordering is on.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const access = $derived(ws.access);
  const vertical = $derived(businessVertical());
  const title = $derived(paymentsLabel(ws.access));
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
        if (saved.qrCodesCreated > 0) {
          toast.success(m.settings_qr_codes_created({ count: String(saved.qrCodesCreated) }));
        }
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
  const one = $derived(formatMoney('1.00', ws.currency));
  /** Table QR: shown where the business has it, or a restaurant that can turn it on. */
  const showQr = $derived(access.qrOrdering.read || vertical === 'restaurant');
  const readOnly = $derived(
    (upi.loaded && !upi.editable) || (access.qrOrdering.read && qr.loaded && !qr.editable),
  );
</script>

<svelte:head
  ><title>{m.settings_head({ section: title, app: env.PUBLIC_APP_NAME })}</title></svelte:head
>

{#snippet toggle(
  label: string,
  description: string,
  checked: boolean,
  set: (v: boolean) => void,
  disabled: boolean,
  indent = false,
)}
  <SettingRow {label} {description} {indent}>
    {#snippet control()}
      <Switch bind:checked={() => checked, set} {disabled} />
    {/snippet}
  </SettingRow>
{/snippet}

{#snippet qrNote()}{m.settings_pay_qr_footnote()}{/snippet}

<div class="flex flex-col gap-10">
  <PageHeader
    {title}
    description={access.qrOrdering.read ? m.settings_pay_lead() : m.settings_u4m_pay_lead_upi()}
  />

  {#if readOnly}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}

  <div class="flex flex-col gap-8">
    <SettingsGroup id="upi" title={m.settings_pay_upi()} description={m.settings_pay_upi_desc()}>
      {#if !upi.loaded && upiQuery.isError}
        <ErrorState
          title={m.settings_section_error_title({ what: m.settings_pay_noun_upi() })}
          message={m.settings_section_error_body({
            message: toPresentedError(upiQuery.error).message,
          })}
          onRetry={() => upiQuery.refetch()}
          retrying={upiQuery.isFetching}
          class="items-start text-left"
        />
      {:else if !upi.loaded || !upi.draft}
        <FormSkeleton rows={3} toggles />
      {:else}
        {@const d = upi.draft}
        <ConflictAlert form={upi} />
        {@render toggle(
          m.settings_pay_accept(),
          d.enabled ? m.settings_u4m_upi_on() : m.settings_pay_upi_off(),
          d.enabled,
          (v) => (upi.draft!.enabled = v),
          !upi.editable,
        )}
        {#if d.enabled}
          <SettingRow
            indent
            layout="stacked"
            label={m.settings_pay_upi_id()}
            description={m.settings_u4m_upi_id_hint()}
            error={ue.vpa}
          >
            {#snippet control()}
              <Input
                bind:value={upi.draft!.vpa}
                placeholder="yourshop@okhdfcbank"
                autocomplete="off"
                spellcheck="false"
                class="w-full max-w-md"
                disabled={!upi.editable}
              />
            {/snippet}
          </SettingRow>
          <SettingRow
            indent
            layout="stacked"
            label={m.settings_pay_merchant()}
            description={m.settings_u4m_upi_name_hint()}
            error={ue.merchantName}
          >
            {#snippet control()}
              <Input
                bind:value={upi.draft!.merchantName}
                maxlength={50}
                class="w-full max-w-md"
                disabled={!upi.editable}
              />
            {/snippet}
          </SettingRow>
          {#if upiQuery.data?.enabled && upiQuery.data.vpa && !upi.dirty}
            <SettingRow
              indent
              label={m.settings_u4m_upi_test()}
              description={m.settings_pay_test_caption({ amount: one })}
              error={testError}
            >
              {#snippet control()}
                {#if !testQr}
                  <Button variant="outline" size="sm" loading={testBusy} onclick={showTestQr}>
                    <Icon name="qr" size={16} />
                    {m.settings_pay_show_test()}
                  </Button>
                {/if}
              {/snippet}
            </SettingRow>
            {#if testQr}
              <div class="py-4 last:pb-0">
                <img
                  src={testQr}
                  alt={m.settings_pay_test_qr_alt({ amount: one, vpa: upiQuery.data.vpa })}
                  class="size-44 rounded-lg border"
                />
              </div>
            {/if}
          {/if}
        {/if}
      {/if}
    </SettingsGroup>

    {#if showQr}
      <SettingsGroup
        id="qr-ordering"
        title={m.settings_pay_qr()}
        description={m.settings_pay_qr_desc()}
        footnote={access.qrOrdering.read && qr.draft?.selfOrderEnabled ? qrNote : undefined}
      >
        {#if !access.qrOrdering.read}
          <SettingRow label={m.settings_pay_qr_take()} description={m.settings_pay_qr_off()}>
            {#snippet control()}
              {#if access.sections.features.read}
                <Button variant="outline" size="sm" href="{ws.base}/features"
                  >{m.settings_pay_open_features()}</Button
                >
              {/if}
            {/snippet}
          </SettingRow>
        {:else if !qr.loaded && qrQuery.isError}
          <ErrorState
            title={m.settings_section_error_title({ what: m.settings_pay_noun_qr() })}
            message={m.settings_section_error_body({
              message: toPresentedError(qrQuery.error).message,
            })}
            onRetry={() => qrQuery.refetch()}
            retrying={qrQuery.isFetching}
            class="items-start text-left"
          />
        {:else if !qr.loaded || !qr.draft}
          <FormSkeleton rows={4} toggles />
        {:else}
          {@const q = qr.draft}
          {@const off = !qr.editable}
          <ConflictAlert form={qr} />
          {@render toggle(
            m.settings_pay_qr_take(),
            q.selfOrderEnabled ? m.settings_pay_qr_take_on() : m.settings_pay_qr_take_off(),
            q.selfOrderEnabled,
            (v) => (qr.draft!.selfOrderEnabled = v),
            off,
          )}
          {#if q.selfOrderEnabled}
            {@render toggle(
              m.settings_pay_qr_seated(),
              m.settings_pay_qr_seated_desc(),
              q.qrRequireSeated,
              (v) => (qr.draft!.qrRequireSeated = v),
              off,
              true,
            )}
            {@render toggle(
              m.settings_pay_qr_pin(),
              m.settings_pay_qr_pin_desc(),
              q.qrTablePin,
              (v) => (qr.draft!.qrTablePin = v),
              off,
              true,
            )}
            {@render toggle(
              m.settings_pay_qr_skip_approval(),
              m.settings_pay_qr_skip_approval_desc(),
              q.qrSkipApprovalAfterAccept,
              (v) => (qr.draft!.qrSkipApprovalAfterAccept = v),
              off,
              true,
            )}
          {/if}
          {@render toggle(
            m.settings_pay_qr_call(),
            m.settings_pay_qr_call_desc(),
            q.serviceRequestsEnabled,
            (v) => (qr.draft!.serviceRequestsEnabled = v),
            off,
          )}
        {/if}
      </SettingsGroup>
    {/if}

    <PaymentLinks {ws} current="payments" />
  </div>

  <SettingsSave {forms} />
</div>
