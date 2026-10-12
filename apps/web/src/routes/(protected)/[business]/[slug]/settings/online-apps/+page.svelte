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
    type AggregatorChannel,
  } from '@ocopus/domain';
  import { Field, Icon, Input, Switch } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import { appDotClass } from '$lib/orders/AppOrderChip.svelte';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';

  /**
   * Settings › Online apps (restroiq-gaps-brief §3.6, AG-04/05; every plan,
   * D-AG-2). Which delivery apps the till offers for keying in their orders,
   * each operator's GSTIN (GSTR-1 Table 14(b) is reported against it) and a
   * commission % used only for estimated net in reports. MANAGER+ edits;
   * saved with the section version (409 SETTINGS_CONFLICT) and audited.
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
      label: 'Online apps',
      seed: () => (settings.data ? toDraft(settings.data) : null),
      editable: () => ws.access.sections['online-apps'].write,
      validate: (d) => {
        const e: Record<string, string> = {};
        for (const c of d.channels) {
          const g = c.operatorGstin.trim().toUpperCase();
          if (g && !GSTIN_PATTERN.test(g)) e[`${c.channel}.gstin`] = 'Enter the 15-character GSTIN.';
          const p = c.commissionPct.trim();
          if (p && (!PCT.test(p) || Number(p) > AGGREGATOR_COMMISSION_MAX)) {
            e[`${c.channel}.pct`] = `Enter 0 to ${AGGREGATOR_COMMISSION_MAX}.`;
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
  const appName = (c: AggregatorChannel) => AGGREGATOR_CHANNEL_INFO[c].label;
  const operator = (c: AggregatorChannel) => (c === 'other' ? 'the app' : appName(c));
</script>

<svelte:head><title>Online apps · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Online apps"
  lead="Swiggy and Zomato orders you key in at the till, so the kitchen gets a ticket and your books get the sale right."
/>

{#if settings.isError}
  <SectionError
    what="the online app settings"
    message={toPresentedError(settings.error).message}
    onRetry={() => settings.refetch()}
    retrying={settings.isFetching}
  />
{:else}
  <SettingsBlock
    id="apps"
    title="Apps on the till"
    description="Each app that's on appears under Online app in the till's order type menu."
  >
    {#if !form.loaded || !form.draft}
      <FormSkeleton rows={3} toggles />
    {:else}
      {@const d = form.draft}
      {@const ro = !form.editable}
      <ConflictAlert {form} />
      <ul class="flex flex-col divide-y border-y" data-online-apps>
        {#each d.channels as row, i (row.channel)}
          <li class="flex flex-col gap-4 py-4">
            <Field.Root
              orientation="horizontal"
              disabled={ro}
              class="flex-nowrap items-start justify-between gap-6"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label class="flex items-center gap-2 text-sm font-medium text-foreground">
                  <span
                    aria-hidden="true"
                    class="size-2.5 shrink-0 rounded-full {appDotClass(row.channel)}"
                  ></span>
                  {appName(row.channel)}
                </Field.Label>
                <Field.Description>
                  {row.channel === 'other'
                    ? 'magicpin, ONDC buyer apps and other e-commerce operators.'
                    : `Orders taken on ${appName(row.channel)}, keyed in with their order id.`}
                </Field.Description>
              </div>
              <Switch
                bind:checked={d.channels[i]!.enabled}
                disabled={ro}
                class="mt-0.5"
                aria-label="Offer {appName(row.channel)} on the till"
              />
            </Field.Root>
            {#if row.enabled}
              <div class="grid gap-4 pl-[1.125rem] sm:grid-cols-[minmax(0,1fr)_11rem]">
                <Field.Root invalid={!!errors[`${row.channel}.gstin`]} disabled={ro}>
                  <Field.Label>Operator GSTIN</Field.Label>
                  <Input
                    bind:value={d.channels[i]!.operatorGstin}
                    autocomplete="off"
                    autocapitalize="characters"
                    spellcheck={false}
                    maxlength={15}
                    class="font-mono uppercase"
                    disabled={ro}
                  />
                  {#if errors[`${row.channel}.gstin`]}
                    <Field.Error message={errors[`${row.channel}.gstin`]} />
                  {:else}
                    <Field.Description>
                      For your state, from the GST invoice {operator(row.channel)} sends you. GSTR-1
                      Table 14(b) is reported against it.
                    </Field.Description>
                  {/if}
                </Field.Root>
                <Field.Root invalid={!!errors[`${row.channel}.pct`]} disabled={ro}>
                  <Field.Label>Commission (%)</Field.Label>
                  <Input
                    bind:value={d.channels[i]!.commissionPct}
                    inputmode="decimal"
                    autocomplete="off"
                    class="tabular-nums"
                    disabled={ro}
                  />
                  {#if errors[`${row.channel}.pct`]}
                    <Field.Error message={errors[`${row.channel}.pct`]} />
                  {:else}
                    <Field.Description>Estimated net in reports only.</Field.Description>
                  {/if}
                </Field.Root>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="tax"
    title="How app orders are booked"
    description="The rules the server applies to every order keyed in as an online app order."
  >
    <ul class="flex flex-col divide-y border-y text-sm" data-online-apps-rules>
      {#each [
        ['tax', 'No GST is added. Swiggy, Zomato and other e-commerce operators pay the 5% under section 9(5).'],
        ['receipts', "They don't take a number from your tax invoice series. The app invoices its customer."],
        ['reports', 'The GST export lists them in GSTR-1 Table 14(b), one row per operator GSTIN, not in B2C or HSN.'],
        ['payments', 'They are recorded as paid to the app, never as cash. Refunds go back to the app.'],
      ] as const as [icon, text] (icon)}
        <li class="flex items-start gap-3 py-3">
          <Icon name={icon} size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
          <span class="text-foreground">{text}</span>
        </li>
      {/each}
    </ul>
    <p class="text-sm text-muted-foreground">
      Confirm this treatment, and how packaging charges are billed on app orders, with your CA.
    </p>
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
