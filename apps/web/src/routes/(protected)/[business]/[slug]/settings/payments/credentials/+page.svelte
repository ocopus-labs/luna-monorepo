<script lang="ts">
  import { fetchMaskedCredentials, settingsKeys, toPresentedError } from '@ocopus/client-core';
  import { BUSINESS_GATEWAYS } from '@ocopus/domain/browser';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, ErrorState, PageHeader } from '@ocopus/ui';
  import { browser } from '$app/environment';
  import { publicEnv } from '$lib/env';
  import { readinessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms } from '$lib/settings/form.svelte';
  import { readinessText } from '$lib/settings/money-labels';
  import GatewaySection from '$lib/settings/payments/GatewaySection.svelte';
  import PaymentLinks from '$lib/settings/payments/PaymentLinks.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Payment gateways (PRD 16 §5.6, settings-brief §4.5; UI-4f
   * Settings form): Razorpay first (INR launch), then Stripe, one group each;
   * Dodo is platform billing and never shown. Secrets are write-only and
   * never displayed. A missing webhook secret is the one step left to set up
   * (payments would never be confirmed, SET-FR-20), said as a step, not as a
   * failure.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const readiness = readinessQuery(ws);
  const credentials = createQuery(() => ({
    queryKey: settingsKeys.credentials(ws.businessId),
    queryFn: () => fetchMaskedCredentials(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const forms = new PageForms();

  // SET-FR-19: the public API origin; in development this app's own address.
  const configured = env.PUBLIC_BACKEND_URL || env.PUBLIC_API_BASE;
  const devFallback = !configured && import.meta.env.DEV;
  const origin = $derived(configured || (devFallback && browser ? location.origin : ''));

  const missingWebhook = $derived(
    readiness.data?.gateways.some(
      (g) => g.enabled && g.source === 'business' && g.issues.includes('webhook_secret_missing'),
    ) ?? false,
  );
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_credentials(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_credentials()} description={m.settings_u4m_gw_lead()} />

  {#if missingWebhook}
    <div data-testid="readiness-strip">
      <Alert tone="warning" title={m.settings_u4m_gw_webhook_step_title()} role="status">
        {m.settings_pay_gw_webhook_body()}
      </Alert>
    </div>
  {:else if readiness.data && !readiness.data.ready}
    <div data-testid="readiness-strip">
      <Alert tone="info" title={readinessText(readiness.data.status)} role="status">
        {m.settings_pay_gw_not_ready_body()}
      </Alert>
    </div>
  {/if}

  {#if !credentials.data && credentials.isError}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_pay_gw_noun_keys() })}
      message={m.settings_section_error_body({
        message: toPresentedError(credentials.error).message,
      })}
      onRetry={() => credentials.refetch()}
      retrying={credentials.isFetching}
    />
  {:else}
    <div class="flex flex-col gap-8">
      {#each BUSINESS_GATEWAYS as provider (provider)}
        <GatewaySection
          {ws}
          {forms}
          {provider}
          credential={credentials.data?.find((c) => c.provider === provider) ?? null}
          gateway={readiness.data?.gateways.find((g) => g.provider === provider) ?? null}
          {origin}
          originIsDevFallback={devFallback}
          refetch={() => credentials.refetch()}
        />
      {/each}
      <PaymentLinks {ws} current="credentials" />
    </div>
    <SettingsSave {forms} />
  {/if}
</div>
