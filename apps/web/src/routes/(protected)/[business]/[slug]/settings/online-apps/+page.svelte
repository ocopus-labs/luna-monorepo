<script lang="ts">
  import {
    fetchOnlineApps,
    saveOnlineApps,
    settingsKeys,
    toPresentedError,
    type OnlineAppsSettings,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    AGGREGATOR_CHANNEL_INFO,
    AGGREGATOR_COMMISSION_MAX,
    GSTIN_PATTERN,
    aggregatorPayee,
    type AggregatorChannel,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    ErrorState,
    FormSkeleton,
    Icon,
    Input,
    PageHeader,
    SettingRow,
    SettingsGroup,
    Switch,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { businessVertical } from '$lib/i18n/vertical';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Online apps (restroiq-gaps-brief §3.6, AG-04/05; every plan,
   * D-AG-2). Which delivery apps the till offers for keying in their orders,
   * each operator's GSTIN (GSTR-1 Table 14(b) is reported against it) and a
   * commission % used only for estimated net in reports. MANAGER+ edits;
   * saved with the section version (409 SETTINGS_CONFLICT) and audited.
   *
   * UI-4f (Settings form): Swiggy and Zomato are food apps, so only a food
   * business is offered them (hidden, not relabelled); a shop keeps "Other
   * app" (ONDC, magicpin). One left on from before is named, with a way to
   * turn it off. The GST rules are in plain words, the legal terms (section
   * 9(5), GSTR-1 Table 14(b)) in the group's footnote.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const settings = createQuery(() => ({
    queryKey: settingsKeys.onlineApps(ws.businessId),
    queryFn: () => fetchOnlineApps(ws.client, ws.businessId),
    staleTime: 0,
  }));

  interface Row {
    channel: AggregatorChannel;
    enabled: boolean;
    operatorGstin: string;
    commissionPct: string;
  }
  interface Draft {
    channels: Row[];
  }
  const toDraft = (s: OnlineAppsSettings): Draft => ({
    channels: s.channels.map((c) => ({
      channel: c.channel,
      enabled: c.enabled,
      operatorGstin: c.operatorGstin ?? '',
      commissionPct: c.commissionPct == null ? '' : String(c.commissionPct),
    })),
  });
  const PCT = /^\d{1,2}(\.\d{1,2})?$/;

  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: m.settings_rail_online_apps,
      seed: () => (settings.data ? toDraft(settings.data) : null),
      editable: () => ws.access.sections['online-apps'].write,
      validate: (d) => {
        const e: Record<string, string> = {};
        for (const c of d.channels) {
          const g = c.operatorGstin.trim().toUpperCase();
          if (g && !GSTIN_PATTERN.test(g)) e[`${c.channel}.gstin`] = m.settings_apps_err_gstin();
          const p = c.commissionPct.trim();
          if (p && (!PCT.test(p) || Number(p) > AGGREGATOR_COMMISSION_MAX)) {
            e[`${c.channel}.pct`] = m.settings_apps_err_pct({ max: AGGREGATOR_COMMISSION_MAX });
          }
        }
        return e;
      },
      save: async (d) => {
        const saved = await saveOnlineApps(ws.client, ws.businessId, {
          channels: d.channels.map((c) => ({
            channel: c.channel,
            enabled: c.enabled,
            operatorGstin: c.operatorGstin.trim() ? c.operatorGstin.trim().toUpperCase() : null,
            commissionPct: c.commissionPct.trim() ? Number(c.commissionPct) : null,
          })),
          expectedVersion: settings.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(settingsKeys.onlineApps(ws.businessId), saved);
        return toDraft(saved);
      },
      refetch: () => settings.refetch(),
    }),
  );
  const errors = $derived(form.visibleErrors);
  // Swiggy and Zomato are brand names; only "Other app" and "the app" are words.
  const appName = (c: AggregatorChannel) =>
    c === 'other' ? m.pos_app_other() : AGGREGATOR_CHANNEL_INFO[c].label;
  const operator = (c: AggregatorChannel) =>
    c === 'other' ? m.settings_apps_the_app() : aggregatorPayee(c);
  const vertical = $derived(businessVertical());
  const food = $derived(vertical === 'restaurant');
  /** Channels this vertical is offered: a shop only sees "Other app". */
  const offered = (c: AggregatorChannel) => food || c === 'other';
  /** Food apps still on at a business that isn't offered them. */
  const strays = $derived(
    (form.draft?.channels ?? []).filter((c) => !offered(c.channel) && c.enabled),
  );
  function turnOffStrays() {
    if (!form.draft) return;
    form.draft = {
      channels: form.draft.channels.map((c) => (offered(c.channel) ? c : { ...c, enabled: false })),
    };
  }
  const RULE_TEXT = $derived([
    ['tax', m.settings_u4m_apps_rule_tax()],
    ['receipts', m.settings_apps_rule_receipts()],
    ['reports', m.settings_u4m_apps_rule_reports()],
    ['payments', m.settings_apps_rule_payments()],
  ] as const);
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_online_apps(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

{#snippet legal()}{m.settings_u4m_apps_legal()}{/snippet}

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_rail_online_apps()}
    description={food ? m.settings_apps_lead() : m.settings_u4m_apps_lead_shop()}
  />

  {#if !form.loaded && settings.isError}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_apps_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(settings.error).message })}
      onRetry={() => settings.refetch()}
      retrying={settings.isFetching}
    />
  {:else if !form.loaded || !form.draft}
    <FormSkeleton rows={3} toggles />
  {:else}
    {@const d = form.draft}
    {@const ro = !form.editable}
    {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    <ConflictAlert {form} />
    {#if strays.length > 0}
      <Alert tone="warning" title={m.settings_u4m_apps_strays_title()}>
        {m.settings_u4m_apps_strays_body({
          apps: strays
            .map((c) => appName(c.channel))
            .reduce((first, second) => m.settings_list_and({ first, second })),
        })}
        {#snippet actions()}
          {#if !ro}
            <Button variant="outline" onclick={turnOffStrays}
              >{m.settings_u4m_apps_strays_off()}</Button
            >
          {/if}
        {/snippet}
      </Alert>
    {/if}

    <div class="flex flex-col gap-8">
      <SettingsGroup id="apps" title={m.settings_apps_title()} description={m.settings_apps_desc()}>
        {#each d.channels as row, i (row.channel)}
          {#if offered(row.channel)}
            <SettingRow
              label={appName(row.channel)}
              description={row.channel === 'other'
                ? m.settings_apps_other_desc()
                : m.settings_apps_app_desc({ app: appName(row.channel) })}
            >
              {#snippet control()}
                <Switch bind:checked={d.channels[i]!.enabled} disabled={ro} />
              {/snippet}
            </SettingRow>
            {#if row.enabled}
              <SettingRow
                indent
                label={m.settings_u4m_apps_gstin()}
                description={m.settings_u4m_apps_gstin_hint({ payee: operator(row.channel) })}
                error={errors[`${row.channel}.gstin`]}
              >
                {#snippet control()}
                  <Input
                    bind:value={d.channels[i]!.operatorGstin}
                    autocomplete="off"
                    autocapitalize="characters"
                    spellcheck={false}
                    maxlength={15}
                    class="w-48 font-mono uppercase"
                    disabled={ro}
                  />
                {/snippet}
              </SettingRow>
              <SettingRow
                indent
                label={m.settings_apps_commission()}
                description={m.settings_apps_commission_hint()}
                error={errors[`${row.channel}.pct`]}
              >
                {#snippet control()}
                  <Input
                    bind:value={d.channels[i]!.commissionPct}
                    inputmode="decimal"
                    autocomplete="off"
                    class="w-20 text-right tabular-nums"
                    disabled={ro}
                  />
                {/snippet}
              </SettingRow>
            {/if}
          {/if}
        {/each}
      </SettingsGroup>

      <SettingsGroup
        id="tax"
        title={m.settings_apps_rules_title()}
        description={m.settings_apps_rules_desc()}
        footnote={legal}
      >
        {#each RULE_TEXT as [icon, text] (icon)}
          <p
            class="flex min-h-12 items-start gap-3 py-4 text-sm text-pretty text-foreground first:pt-0 last:pb-0"
            data-online-apps-rule
          >
            <Icon name={icon} size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
            <span>{text}</span>
          </p>
        {/each}
      </SettingsGroup>
    </div>

    <SettingsSave {forms} />
  {/if}
</div>
