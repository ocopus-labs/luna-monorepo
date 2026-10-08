<script lang="ts">
  import {
    fetchUpiSettingsView,
    readinessSentence,
    saveBusinessSettings,
    settingsKeys,
    toPresentedError,
    type SettingsBusiness,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { PAYMENT_TENDERS, PAYMENT_TENDER_LABELS, type PaymentTender } from '@ocopus/domain';
  import { Field, Icon, Switch } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, readinessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Payment methods (PRD 16 §5.4, SET-FR-11..13): the POS tender
   * list from the one domain vocabulary (Q66), at least one on. Tenders that
   * rely on UPI or a gateway say whether that is set up. Currency is INR at
   * launch and read-only.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const business = businessQuery(ws);
  const readiness = readinessQuery(ws);
  const upi = createQuery(() => ({
    queryKey: settingsKeys.upi(ws.businessId),
    queryFn: () => fetchUpiSettingsView(ws.client, ws.businessId),
    staleTime: 0,
    enabled: ws.access.sections.payments.read,
  }));

  type Tenders = Record<PaymentTender, boolean>;
  const toTenders = (b: SettingsBusiness): Tenders => {
    const saved = b.paymentMethods ?? ['cash'];
    return Object.fromEntries(PAYMENT_TENDERS.map((t) => [t, saved.includes(t)])) as Tenders;
  };

  const DESCRIPTIONS: Record<PaymentTender, string> = {
    cash: 'Notes and coins at the counter.',
    card: 'The card machine on your counter. It works without a payment gateway.',
    upi: 'Customers scan your UPI QR at the counter or the table.',
    digital: 'Wallets and other digital payments you record by hand.',
  };

  const forms = new PageForms();
  const tenders = forms.add(
    new SectionForm<Tenders>({
      label: 'Payment methods',
      seed: () => (business.data ? toTenders(business.data) : null),
      editable: () => ws.access.sections['payment-methods'].write,
      validate: (d): Record<string, string> =>
        PAYMENT_TENDERS.some((t) => d[t]) ? {} : { tenders: 'Keep at least one way to pay.' },
      save: async (d) => {
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          paymentMethods: PAYMENT_TENDERS.filter((t) => d[t]),
          expectedVersions: { paymentMethods: business.data?.versions.paymentMethods ?? 0 },
        });
        ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
        await ws.refreshContext();
        return toTenders(saved);
      },
      refetch: () => business.refetch(),
    }),
  );
  const errors = $derived(tenders.visibleErrors);

  /** The setup line under a tender that depends on UPI or a gateway; null when none applies. */
  function setupLine(t: PaymentTender): { ok: boolean; text: string; href: string | null } | null {
    if (t === 'upi') {
      if (!upi.data) return null;
      return upi.data.enabled && upi.data.vpa
        ? { ok: true, text: `UPI is set up (${upi.data.vpa}).`, href: null }
        : {
            ok: false,
            text: 'Turn on UPI and add your UPI ID so customers can scan to pay.',
            href: `${ws.base}/payments`,
          };
    }
    if (t === 'digital') {
      const r = readiness.data;
      if (!r) return null;
      return r.ready
        ? { ok: true, text: readinessSentence(r.status), href: null }
        : {
            ok: false,
            text: `Online card payments need a payment gateway. ${readinessSentence(r.status)}.`,
            href: ws.access.sections.credentials.read ? `${ws.base}/payments/credentials` : null,
          };
    }
    return null;
  }
</script>

<svelte:head><title>Payment methods · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader title="Payment methods" lead="What the till offers when you take a payment." />

{#if business.isError}
  <SectionError
    what="your payment methods"
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else}
  <SettingsSection
    id="tenders"
    title="At the till"
    description="Only the methods you switch on appear on the POS payment screen."
  >
    {#if !tenders.loaded || !tenders.draft}
      <FormSkeleton rows={4} toggles />
    {:else}
      {@const draft = tenders.draft}
      <ConflictAlert form={tenders} />
      <ul class="flex flex-col divide-y border-y" aria-label="Payment methods">
        {#each PAYMENT_TENDERS as t (t)}
          {@const line = setupLine(t)}
          <li class="py-4">
            <Field.Root
              orientation="horizontal"
              disabled={!tenders.editable}
              class="flex-nowrap items-start justify-between gap-6"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label class="text-sm font-medium text-foreground"
                  >{PAYMENT_TENDER_LABELS[t]}</Field.Label
                >
                <Field.Description>{DESCRIPTIONS[t]}</Field.Description>
                {#if line && draft[t]}
                  <p
                    class="mt-1 flex items-start gap-1.5 text-sm {line.ok
                      ? 'text-success-soft-foreground'
                      : 'text-warning-soft-foreground'}"
                  >
                    <Icon name={line.ok ? 'check-circle' : 'warning'} size={16} class="mt-0.5 shrink-0" />
                    <span>
                      {line.text}
                      {#if line.href}
                        <a href={line.href} class="text-primary underline underline-offset-4"
                          >Set it up</a
                        >
                      {/if}
                    </span>
                  </p>
                {/if}
              </div>
              <Switch
                bind:checked={() => draft[t], (v) => (tenders.draft = { ...draft, [t]: v })}
                class="mt-0.5"
              />
            </Field.Root>
          </li>
        {/each}
      </ul>
      {#if errors.tenders}
        <p class="text-sm font-medium text-destructive" role="alert">{errors.tenders}</p>
      {/if}
      {#if !tenders.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    {/if}
  </SettingsSection>

  <SettingsSection
    id="currency"
    title="Currency"
    description="Prices, bills and reports use this currency."
  >
    <p class="text-sm text-foreground">Indian Rupee (INR)</p>
  </SettingsSection>

  {#if ws.access.sections.payments.read || ws.access.sections.credentials.read}
    <SettingsSection
      id="related"
      title="Online and UPI"
      description="Where UPI collection and online payment gateways are set up."
    >
      <ul class="flex flex-col divide-y border-y">
        {#if ws.access.sections.payments.read}
          <li>
            <a
              href="{ws.base}/payments"
              class="flex min-h-12 items-center justify-between gap-4 py-3 text-sm text-foreground hover:text-primary"
            >
              UPI and QR ordering <Icon name="chevron-right" size={16} />
            </a>
          </li>
        {/if}
        {#if ws.access.sections.credentials.read}
          <li>
            <a
              href="{ws.base}/payments/credentials"
              class="flex min-h-12 items-center justify-between gap-4 py-3 text-sm text-foreground hover:text-primary"
            >
              Payment gateways <Icon name="chevron-right" size={16} />
            </a>
          </li>
        {/if}
      </ul>
    </SettingsSection>
  {/if}

  <SaveBar {forms} />
{/if}
