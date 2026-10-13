<script lang="ts">
  import {
    fetchMaskedCredentials,
    readinessSentence,
    settingsKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { BUSINESS_GATEWAYS } from '@ocopus/domain/browser';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert } from '@ocopus/ui';
  import { browser } from '$app/environment';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import { readinessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms } from '$lib/settings/form.svelte';
  import GatewaySection from '$lib/settings/payments/GatewaySection.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Payment gateways (PRD 16 §5.6, settings-brief §4.5): Razorpay
   * first (INR launch), then Stripe; Dodo is platform billing and never shown.
   * Secrets are write-only; a missing webhook secret is a blocking warning
   * because payments would never be confirmed (SET-FR-20).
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

<svelte:head><title>Payment gateways · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Payment gateways"
  lead="Connect your own Razorpay or Stripe account to take online and prepaid QR payments."
/>

{#if missingWebhook}
  <div class="mb-6" data-testid="readiness-strip">
    <Alert tone="warning" title={readinessSentence('webhook_secret_missing')} role="alert">
      Paste the webhook signing secret below. Without it, gateway payments are never confirmed.
    </Alert>
  </div>
{:else if readiness.data && !readiness.data.ready}
  <div class="mb-6" data-testid="readiness-strip">
    <Alert tone="info" title={readinessSentence(readiness.data.status)} role="status">
      Customers can't pay online until a gateway is connected. Cash and counter payments still work.
    </Alert>
  </div>
{/if}

{#if credentials.isError}
  <SectionError
    what="your gateway keys"
    message={toPresentedError(credentials.error).message}
    onRetry={() => credentials.refetch()}
    retrying={credentials.isFetching}
  />
{:else}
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
  <SaveBar {forms} />
{/if}
