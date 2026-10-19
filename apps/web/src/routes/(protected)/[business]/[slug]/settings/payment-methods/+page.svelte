<script lang="ts">
  import {
    fetchUpiSettingsView,
    saveBusinessSettings,
    settingsKeys,
    toPresentedError,
    type SettingsBusiness,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { PAYMENT_TENDERS, type PaymentTender } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Field, Icon, Switch } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { tenderLabel } from '$lib/settings/money-labels';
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

  const DESCRIPTIONS: Record<PaymentTender, () => string> = {
    cash: m.settings_methods_desc_cash,
    card: m.settings_methods_desc_card,
    upi: m.settings_methods_desc_upi,
    digital: m.settings_methods_desc_digital,
  };

  const forms = new PageForms();
  const tenders = forms.add(
    new SectionForm<Tenders>({
      label: m.settings_rail_payment_methods,
      seed: () => (business.data ? toTenders(business.data) : null),
      editable: () => ws.access.sections['payment-methods'].write,
      validate: (d): Record<string, string> =>
        PAYMENT_TENDERS.some((t) => d[t]) ? {} : { tenders: m.settings_methods_err_keep_one() },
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
        ? { ok: true, text: m.settings_methods_upi_set({ vpa: upi.data.vpa }), href: null }
        : {
            ok: false,
            text: m.settings_methods_upi_missing(),
            href: `${ws.base}/payments`,
          };
    }
    return null;
  }
</script>

<svelte:head
  ><title
    >{m.settings_head({
      section: m.settings_rail_payment_methods(),
      app: env.PUBLIC_APP_NAME,
    })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_payment_methods()} lead={m.settings_methods_lead()} />

{#if business.isError}
  <SectionError
    what={m.settings_methods_noun()}
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else}
  <SettingsBlock
    id="tenders"
    title={m.settings_methods_tenders_title()}
    description={m.settings_methods_tenders_desc()}
  >
    {#if !tenders.loaded || !tenders.draft}
      <FormSkeleton rows={4} toggles />
    {:else}
      {@const draft = tenders.draft}
      <ConflictAlert form={tenders} />
      <fieldset aria-describedby={errors.tenders ? 'tenders-error' : undefined}>
        <legend class="sr-only">{m.settings_rail_payment_methods()}</legend>
        <ul class="flex flex-col divide-y border-y">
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
                    >{tenderLabel(t)}</Field.Label
                  >
                  <Field.Description>{DESCRIPTIONS[t]()}</Field.Description>
                  {#if line && draft[t]}
                    <p
                      class="mt-1 flex items-start gap-1.5 text-sm {line.ok
                        ? 'text-success-soft-foreground'
                        : 'text-warning-soft-foreground'}"
                    >
                      <Icon
                        name={line.ok ? 'check-circle' : 'warning'}
                        size={16}
                        class="mt-0.5 shrink-0"
                      />
                      <span>
                        {line.text}
                        {#if line.href}
                          <a href={line.href} class="text-primary underline underline-offset-4"
                            >{m.settings_methods_set_it_up()}</a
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
      </fieldset>
      {#if errors.tenders}
        <p id="tenders-error" class="text-sm font-medium text-destructive" role="alert">
          {errors.tenders}
        </p>
      {/if}
      {#if !tenders.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="currency"
    title={m.settings_methods_currency()}
    description={m.settings_methods_currency_desc()}
  >
    <p class="text-sm text-foreground">{m.settings_methods_inr()}</p>
  </SettingsBlock>

  {#if ws.access.sections.payments.read || ws.access.sections.credentials.read}
    <SettingsBlock
      id="related"
      title={m.settings_methods_related()}
      description={m.settings_methods_related_desc()}
    >
      <ul class="flex flex-col divide-y border-y">
        {#if ws.access.sections.payments.read}
          <li>
            <a
              href="{ws.base}/payments"
              class="flex min-h-12 items-center justify-between gap-4 py-3 text-sm text-foreground hover:text-primary"
            >
              {m.settings_rail_payments()}
              <Icon name="chevron-right" size={16} />
            </a>
          </li>
        {/if}
        {#if ws.access.sections.credentials.read}
          <li>
            <a
              href="{ws.base}/payments/credentials"
              class="flex min-h-12 items-center justify-between gap-4 py-3 text-sm text-foreground hover:text-primary"
            >
              {m.settings_rail_credentials()}
              <Icon name="chevron-right" size={16} />
            </a>
          </li>
        {/if}
      </ul>
    </SettingsBlock>
  {/if}

  <SaveBar {forms} />
{/if}
