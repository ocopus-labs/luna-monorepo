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
  import {
    ErrorState,
    FormSkeleton,
    PageHeader,
    SettingRow,
    SettingsGroup,
    Switch,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import { tenderLabel } from '$lib/settings/money-labels';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import PaymentLinks from '$lib/settings/payments/PaymentLinks.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Payment methods (PRD 16 §5.4, SET-FR-11..13; UI-4f Settings
   * form): the POS tender list from the one domain vocabulary (Q66), at least
   * one on. UPI says whether it is set up, with a link to its page. Currency
   * is INR at launch and read-only. The other two payment pages are linked
   * at the end (`PaymentLinks`). CQ-3 (PD-20): whether cash needs an open
   * drawer, required by default; only an owner may turn it off. It is saved
   * with the tenders (one `paymentMethods` version, one form).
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

  type Tenders = Record<PaymentTender, boolean> & { drawerRequired: boolean };
  const toTenders = (b: SettingsBusiness): Tenders => {
    const saved = b.paymentMethods ?? ['cash'];
    return {
      ...(Object.fromEntries(PAYMENT_TENDERS.map((t) => [t, saved.includes(t)])) as Record<
        PaymentTender,
        boolean
      >),
      drawerRequired: b.cashDrawerRequired,
    };
  };
  /** CQ-3: the drawer rule is a cash control over the whole team: owners only. */
  const drawerEditable = $derived(ws.access.sections['payment-methods'].write && ws.access.isOwner);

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
        const drawerChanged = d.drawerRequired !== business.data?.cashDrawerRequired;
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          paymentMethods: PAYMENT_TENDERS.filter((t) => d[t]),
          // Sent only when changed: a manager saving tenders never touches it.
          ...(drawerChanged ? { cashDrawerRequired: d.drawerRequired } : {}),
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
  const disabled = $derived(!tenders.editable);

  /** UPI on at the till but not set up: say so under the group, with the way to fix it. */
  const upiMissing = $derived(
    !!tenders.draft?.upi && !!upi.data && !(upi.data.enabled && upi.data.vpa),
  );
  const upiReady = $derived(!!upi.data?.enabled && !!upi.data.vpa);

  /** "What happens": the saved tenders as one sentence. */
  const summary = $derived.by(() => {
    const b = tenders.baseline;
    if (!b) return '';
    const on = PAYMENT_TENDERS.filter((t) => b[t]).map((t) => tenderLabel(t).toLowerCase());
    const list = on.reduce((first, second) => m.settings_list_and({ first, second }));
    return m.settings_u4m_methods_summary({ list });
  });
</script>

<svelte:head
  ><title
    >{m.settings_head({
      section: m.settings_rail_payment_methods(),
      app: env.PUBLIC_APP_NAME,
    })}</title
  ></svelte:head
>

{#snippet tenderNote()}
  {#if errors.tenders}
    <span class="font-medium text-destructive" role="alert">{errors.tenders}</span>
  {:else if upiMissing}
    <span class="text-warning-ink">{m.settings_methods_upi_missing()}</span>
    <a
      href="{ws.base}/payments"
      class="inline-flex min-h-10 items-center font-medium text-primary underline underline-offset-4"
      >{m.settings_methods_set_it_up()}</a
    >
  {/if}
{/snippet}

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_payment_methods()} description={m.settings_methods_lead()} />

  {#if !tenders.loaded && business.isError}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_methods_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(business.error).message })}
      onRetry={() => business.refetch()}
      retrying={business.isFetching}
    />
  {:else if !tenders.loaded || !tenders.draft}
    <FormSkeleton rows={4} toggles />
  {:else}
    {@const draft = tenders.draft}
    {#if disabled}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    <ConflictAlert form={tenders} />
    <p class="text-sm text-pretty text-foreground" data-testid="methods-summary">{summary}</p>

    <div class="flex flex-col gap-8">
      <SettingsGroup
        id="tenders"
        title={m.settings_methods_tenders_title()}
        description={m.settings_methods_tenders_desc()}
        footnote={errors.tenders || upiMissing ? tenderNote : undefined}
      >
        {#each PAYMENT_TENDERS as t (t)}
          <SettingRow
            label={tenderLabel(t)}
            description={t === 'upi' && draft.upi && upiReady && upi.data
              ? `${DESCRIPTIONS[t]()} ${m.settings_methods_upi_set({ vpa: upi.data.vpa })}`
              : DESCRIPTIONS[t]()}
          >
            {#snippet control()}
              <Switch
                {disabled}
                bind:checked={() => draft[t], (v) => (tenders.draft = { ...draft, [t]: v })}
              />
            {/snippet}
          </SettingRow>
        {/each}
      </SettingsGroup>

      <SettingsGroup
        id="cash-drawer"
        title={m.settings_methods_drawer_title()}
        description={m.settings_methods_drawer_desc()}
      >
        <SettingRow
          label={m.settings_methods_drawer_required()}
          description={drawerEditable
            ? m.settings_methods_drawer_required_desc()
            : `${m.settings_methods_drawer_required_desc()} ${m.settings_methods_drawer_owner()}`}
        >
          {#snippet control()}
            <Switch
              disabled={disabled || !drawerEditable}
              data-testid="cash-drawer-required"
              bind:checked={
                () => draft.drawerRequired, (v) => (tenders.draft = { ...draft, drawerRequired: v })
              }
            />
          {/snippet}
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        id="currency"
        title={m.settings_methods_currency()}
        description={m.settings_methods_currency_desc()}
      >
        <SettingRow
          label={m.settings_methods_currency()}
          description={m.settings_u4m_currency_fixed()}
        >
          {#snippet control()}
            <span class="block text-right text-sm text-foreground">{m.settings_methods_inr()}</span>
          {/snippet}
        </SettingRow>
      </SettingsGroup>

      <PaymentLinks {ws} current="payment-methods" />
    </div>

    <SettingsSave {forms} />
  {/if}
</div>
