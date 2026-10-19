<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    dailySummaryKeys,
    fetchDailySummarySettings,
    fetchSummaryRecipients,
    removeSummaryRecipient,
    resendSummaryRecipientCode,
    saveDailySummarySettings,
    sendDailySummaryTest,
    timeZoneLabel,
    toPresentedError,
    type DailySummarySettings,
    type SummaryRecipient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { DAILY_SUMMARY_SECTIONS, type DailySummarySection } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    ConfirmDialog,
    DropdownMenu,
    EmptyState,
    Field,
    Icon,
    IconButton,
    Skeleton,
    StatusBadge,
    Switch,
    TimeInput,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import AddRecipientDialog from '$lib/settings/notifications/AddRecipientDialog.svelte';
  import PreviewDialog from '$lib/settings/notifications/PreviewDialog.svelte';
  import {
    clockLabel,
    isQuarterHour,
    recipientNote,
    recipientStatus,
    roleLabel,
    sectionDescription,
    sectionLabel,
  } from '$lib/settings/notifications/present';
  import { featureLabel, tierLabel } from '$lib/settings/feature-labels';

  /**
   * Settings › Notifications › Daily summary (restroiq-gaps-brief §1.8,
   * WA-08): yesterday's sales, orders, payments, drawer and stock every
   * morning, on WhatsApp from Starter and by email on every plan. MANAGER
   * and above only (the API 403s staff; the rail hides it). Recipients are
   * owners, managers and the accountant, each verified with a WhatsApp code.
   * Every figure in the preview is the server's.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();

  const settings = createQuery(() => ({
    queryKey: dailySummaryKeys.settings(ws.businessId),
    queryFn: () => fetchDailySummarySettings(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const recipients = createQuery(() => ({
    queryKey: dailySummaryKeys.recipients(ws.businessId),
    queryFn: () => fetchSummaryRecipients(ws.client, ws.businessId),
    staleTime: 0,
  }));

  interface Draft {
    enabled: boolean;
    sendAt: string;
    sections: DailySummarySection[];
  }
  const toDraft = (s: DailySummarySettings): Draft => ({
    enabled: s.enabled,
    sendAt: s.sendAt,
    sections: [...s.sections],
  });

  const forms = new PageForms();
  const form = forms.add(
    new SectionForm<Draft>({
      label: m.settings_notif_daily_summary,
      seed: () => (settings.data ? toDraft(settings.data) : null),
      editable: () => ws.access.sections.notifications.write && !!settings.data?.canEdit,
      validate: (d) => {
        const e: Record<string, string> = {};
        if (!isQuarterHour(d.sendAt)) e.sendAt = m.settings_notif_err_quarter();
        if (d.enabled && d.sections.length === 0) e.sections = m.settings_notif_err_sections();
        return e;
      },
      save: async (d) => {
        const saved = await saveDailySummarySettings(ws.client, ws.businessId, {
          enabled: d.enabled,
          sendAt: d.sendAt,
          sections: d.sections,
          expectedVersion: settings.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(dailySummaryKeys.settings(ws.businessId), saved);
        return toDraft(saved);
      },
      refetch: () => settings.refetch(),
    }),
  );
  const errors = $derived(form.visibleErrors);

  const s = $derived(settings.data);
  const whatsappOnPlan = $derived(!!s?.whatsapp.planIncludes);
  const whatsappAvailable = $derived(!!s?.whatsapp.available);
  const canEdit = $derived(form.editable);
  const list = $derived(recipients.data?.recipients ?? []);
  const used = $derived(recipients.data?.used ?? 0);
  const cap = $derived(recipients.data?.cap ?? s?.recipientCap ?? 0);
  const full = $derived(used >= cap && cap > 0);
  const mine = $derived(list.find((r) => r.isSelf && r.status === 'active') ?? null);
  const zone = $derived(s ? `${timeZoneLabel(s.timeZone)} (${s.timeZone})` : '');
  const todayKey = $derived(
    new Intl.DateTimeFormat('en-CA', { timeZone: s?.timeZone ?? ws.timezone }).format(new Date()),
  );

  function toggleSection(section: DailySummarySection, on: boolean) {
    if (!form.draft) return;
    const current = form.draft.sections;
    form.draft.sections = DAILY_SUMMARY_SECTIONS.filter((x) =>
      x === section ? on : current.includes(x),
    );
  }

  // ── Recipients ─────────────────────────────────────────────────────────
  let adding = $state(false);
  let resume = $state<SummaryRecipient | null>(null);
  let removing = $state<SummaryRecipient | null>(null);
  let removeBusy = $state(false);
  let previewOpen = $state(false);
  let testing = $state(false);

  const refreshRecipients = () =>
    ws.queryClient.invalidateQueries({ queryKey: dailySummaryKeys.recipients(ws.businessId) });

  function openAdd() {
    resume = null;
    adding = true;
  }
  // From a row menu: open after the menu has closed and handed focus back,
  // or the dialog sees that as an outside interaction and closes at once.
  const afterMenu = (fn: () => void) => setTimeout(fn, 0);
  function enterCode(r: SummaryRecipient) {
    afterMenu(() => {
      resume = r;
      adding = true;
    });
  }

  async function resend(r: SummaryRecipient) {
    try {
      const next = await resendSummaryRecipientCode(ws.client, ws.businessId, r.id);
      void refreshRecipients();
      toast.success(m.settings_notif_code_sent({ address: next.maskedAddress }));
      enterCode(next);
    } catch (error) {
      toast.error(toPresentedError(error).message);
    }
  }

  async function confirmRemove() {
    if (!removing) return;
    removeBusy = true;
    try {
      await removeSummaryRecipient(ws.client, ws.businessId, removing.id);
      toast.success(m.settings_notif_removed_toast({ name: removing.name }));
      removing = null;
      void refreshRecipients();
    } catch (error) {
      toast.error(toPresentedError(error).message);
    } finally {
      removeBusy = false;
    }
  }

  async function sendTest() {
    testing = true;
    try {
      const r = await sendDailySummaryTest(ws.client, ws.businessId);
      toast.success(
        r.channel === 'whatsapp'
          ? m.settings_notif_test_whatsapp({ address: r.maskedAddress })
          : m.settings_notif_test_email({ address: r.maskedAddress }),
        {
          description:
            r.remainingToday === 0
              ? m.settings_notif_test_last()
              : m.settings_notif_tests_left({ count: r.remainingToday }),
        },
      );
      void refreshRecipients();
    } catch (error) {
      toast.error(toPresentedError(error).message);
    } finally {
      testing = false;
    }
  }
</script>

<svelte:head
  ><title
    >{m.settings_head({
      section: m.settings_rail_notifications(),
      app: env.PUBLIC_APP_NAME,
    })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_notifications()} lead={m.settings_notif_lead()} />

{#if settings.isError}
  <SectionError
    what={m.settings_notif_noun_settings()}
    message={toPresentedError(settings.error).message}
    onRetry={() => settings.refetch()}
    retrying={settings.isFetching}
  />
{:else}
  <SettingsBlock
    id="daily-summary"
    title={m.settings_notif_daily_summary()}
    description={m.settings_notif_daily_desc()}
  >
    {#snippet aside()}
      {#if s}
        <StatusBadge
          tone={s.enabled ? 'success' : 'neutral'}
          label={s.enabled ? m.settings_on() : m.settings_off()}
        />
      {/if}
    {/snippet}
    {#if !form.loaded || !form.draft || !s}
      <FormSkeleton rows={3} toggles />
    {:else}
      {@const d = form.draft}
      {@const ro = !canEdit}
      <ConflictAlert {form} />
      <ul class="flex flex-col divide-y border-y" data-summary-settings>
        <li class="py-4">
          <Field.Root
            orientation="horizontal"
            disabled={ro}
            class="flex-nowrap items-start justify-between gap-6"
          >
            <div class="flex min-w-0 flex-1 gap-3">
              <Icon
                name={whatsappOnPlan ? 'messages' : 'mail'}
                size={20}
                class="mt-0.5 shrink-0 text-muted-foreground"
              />
              <div class="flex min-w-0 flex-col gap-0.5">
                <Field.Label class="text-sm font-medium text-foreground">
                  {whatsappOnPlan
                    ? m.settings_feature_daily_summary()
                    : m.settings_feature_daily_summary_email()}
                </Field.Label>
                <Field.Description>
                  {whatsappOnPlan
                    ? m.settings_notif_whatsapp_desc()
                    : m.settings_notif_email_desc()}
                </Field.Description>
              </div>
            </div>
            <Switch bind:checked={d.enabled} disabled={ro} class="mt-0.5" />
          </Field.Root>
          {#if !whatsappOnPlan}
            <p class="mt-3 ml-8 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" data-plan-line>
              <Icon name="lock" size={16} class="text-muted-foreground" />
              <span class="text-muted-foreground">{m.settings_notif_plan_line()}</span>
              {#if ws.access.isOwner && ws.access.sections.billing.read}
                <Button variant="link" size="sm" href="{ws.base}/billing" class="px-1"
                  >{m.settings_see_plans()}</Button
                >
              {/if}
            </p>
          {:else if !whatsappAvailable}
            <Alert tone="info" class="mt-3">
              {m.settings_notif_server_no_whatsapp()}
            </Alert>
          {/if}
        </li>

        <li class="py-4">
          <Field.Root invalid={!!errors.sendAt} disabled={ro} class="gap-2">
            <Field.Label class="text-sm font-medium text-foreground"
              >{m.settings_notif_send_at()}</Field.Label
            >
            <TimeInput bind:value={d.sendAt} step={900} disabled={ro} />
            {#if errors.sendAt}
              <Field.Error message={errors.sendAt} />
            {:else}
              <Field.Description>
                {m.settings_notif_send_at_hint({ time: clockLabel(d.sendAt), zone })}
              </Field.Description>
            {/if}
          </Field.Root>
        </li>

        <li class="py-4">
          <fieldset class="flex min-w-0 flex-col gap-3" disabled={ro}>
            <legend class="text-sm font-medium text-foreground">{m.settings_notif_include()}</legend
            >
            <div class="grid gap-x-6 sm:grid-cols-2" data-summary-sections>
              {#each DAILY_SUMMARY_SECTIONS as section (section)}
                {@const locked = section === 'low_stock' && !s.lowStockAvailable}
                <Field.Root
                  orientation="horizontal"
                  class="min-h-11 flex-nowrap items-start gap-3 py-1.5"
                  disabled={ro || locked}
                >
                  <Checkbox
                    checked={d.sections.includes(section) && !locked}
                    disabled={ro || locked}
                    onCheckedChange={(v) => toggleSection(section, v === true)}
                    class="mt-0.5"
                  />
                  <div class="flex min-w-0 flex-col">
                    <Field.Label class="text-sm font-normal text-foreground">
                      {sectionLabel(section)}
                    </Field.Label>
                    <Field.Description class="text-xs">
                      {locked
                        ? m.settings_notif_needs_feature({
                            feature: featureLabel('inventory', ws.type),
                            tier: tierLabel('GROWTH'),
                          })
                        : sectionDescription(section)}
                    </Field.Description>
                  </div>
                </Field.Root>
              {/each}
            </div>
            {#if errors.sections}<Field.Error message={errors.sections} />{/if}
          </fieldset>
        </li>
      </ul>

      <div class="flex flex-wrap items-center gap-3">
        <Button variant="outline" onclick={() => (previewOpen = true)}>
          <Icon name="eye" size={16} />{m.settings_notif_preview()}
        </Button>
        <Button variant="ghost" onclick={sendTest} loading={testing} disabled={!mine}>
          <Icon name="send" size={16} />{m.settings_notif_send_test()}
        </Button>
        {#if !mine && recipients.data}
          <span class="text-sm text-muted-foreground">{m.settings_notif_test_hint()}</span>
        {/if}
      </div>
      {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="recipients"
    title={m.settings_notif_recipients()}
    description={m.settings_notif_recipients_desc()}
  >
    {#snippet aside()}
      {#if recipients.data}
        <span class="text-sm text-muted-foreground tabular-nums" data-recipient-count
          >{m.settings_notif_used_of({ used, cap })}</span
        >
      {/if}
    {/snippet}

    {#if recipients.isError}
      <SectionError
        what={m.settings_notif_noun_recipients()}
        message={toPresentedError(recipients.error).message}
        onRetry={() => recipients.refetch()}
        retrying={recipients.isFetching}
      />
    {:else if !recipients.data || !s}
      <ul
        class="flex flex-col divide-y border-y"
        aria-busy="true"
        aria-label={m.settings_notif_loading_recipients()}
      >
        {#each [0, 1] as i (i)}
          <li class="flex items-center gap-3 py-3.5">
            <Skeleton class="size-10 rounded-full" />
            <div class="flex flex-1 flex-col gap-2">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-28" />
            </div>
            <Skeleton class="h-6 w-16 rounded-full" />
          </li>
        {/each}
      </ul>
    {:else if list.length === 0}
      <EmptyState
        align="start"
        level={3}
        icon="notifications"
        title={m.settings_notif_empty_title()}
        description={whatsappOnPlan
          ? m.settings_notif_empty_whatsapp()
          : m.settings_notif_empty_email()}
      >
        {#snippet actions()}
          {#if canEdit}
            <Button onclick={openAdd}
              ><Icon name="user-add" size={16} />{m.settings_notif_add()}</Button
            >
          {/if}
        {/snippet}
      </EmptyState>
    {:else}
      <ul class="flex flex-col divide-y border-y" data-recipients>
        {#each list as r (r.id)}
          {@const status = recipientStatus(r)}
          {@const note = recipientNote(r, whatsappOnPlan)}
          <li class="flex items-start gap-3 py-3.5" data-recipient={r.status}>
            <span
              class="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
              aria-hidden="true"
            >
              <Icon name={r.channel === 'whatsapp' ? 'messages' : 'mail'} size={20} />
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <p class="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-sm">
                <span class="truncate font-medium text-foreground">{r.name}</span>
                {#if r.isSelf}<span class="text-muted-foreground"
                    >{m.settings_notif_you_short()}</span
                  >{/if}
                <span class="text-muted-foreground">· {roleLabel(r.role)}</span>
              </p>
              <p class="text-sm text-muted-foreground tabular-nums">
                <!-- i18n-ignore-start -->{r.channel === 'whatsapp'
                  ? 'WhatsApp'
                  : m.settings_general_email()}<!-- i18n-ignore-end -->
                · {r.maskedAddress || m.settings_notif_no_number()}
              </p>
              {#if note}<p class="mt-1 text-xs text-muted-foreground">{note}</p>{/if}
              {#if r.addedBy && r.status !== 'stopped'}
                <p class="text-xs text-muted-foreground">
                  {m.settings_notif_added_by({ name: r.addedBy })}
                </p>
              {/if}
              <StatusBadge
                tone={status.tone}
                label={status.label}
                class="mt-1.5 self-start sm:hidden"
              />
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <StatusBadge tone={status.tone} label={status.label} class="hidden sm:inline-flex" />
              {#if canEdit}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger>
                    {#snippet child({ props })}
                      <IconButton
                        {...props}
                        icon="more"
                        label={m.settings_keys_actions_for({ name: r.name })}
                        class="text-muted-foreground"
                      />
                    {/snippet}
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Content align="end">
                    {#if r.status === 'pending' && r.isSelf}
                      <DropdownMenu.Item onSelect={() => enterCode(r)}
                        ><Icon
                          name="edit"
                          size={16}
                        />{m.settings_notif_enter_code()}</DropdownMenu.Item
                      >
                      <DropdownMenu.Item onSelect={() => void resend(r)}
                        ><Icon
                          name="refresh"
                          size={16}
                        />{m.settings_notif_resend()}</DropdownMenu.Item
                      >
                      <DropdownMenu.Separator />
                    {/if}
                    <DropdownMenu.Item onSelect={() => afterMenu(() => (removing = r))}
                      ><Icon name="trash" size={16} />{m.common_remove()}</DropdownMenu.Item
                    >
                  </DropdownMenu.Content>
                </DropdownMenu.Root>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
      {#if canEdit}
        <div class="flex flex-wrap items-center gap-3">
          <Button variant="outline" onclick={openAdd} disabled={full}>
            <Icon name="user-add" size={16} />{m.settings_notif_add()}
          </Button>
          {#if full}
            <span class="text-sm text-muted-foreground">
              {m.settings_notif_cap({ cap })}
            </span>
          {/if}
        </div>
      {/if}
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />

  {#if s}
    <AddRecipientDialog
      bind:open={adding}
      {ws}
      {resume}
      {whatsappOnPlan}
      {whatsappAvailable}
      onChanged={refreshRecipients}
    />
    <PreviewDialog
      bind:open={previewOpen}
      {ws}
      today={todayKey}
      sendAt={form.draft?.sendAt ?? s.sendAt}
      channel={whatsappOnPlan && whatsappAvailable ? 'whatsapp' : 'email'}
      {whatsappOnPlan}
    />
  {/if}
  <ConfirmDialog
    open={!!removing}
    title={removing
      ? m.settings_dev_remove_q({ name: removing.name })
      : m.settings_notif_remove_recipient_q()}
    description={m.settings_notif_remove_desc({ name: ws.name })}
    confirmLabel={m.common_remove()}
    tone="destructive"
    busy={removeBusy}
    onConfirm={confirmRemove}
    onCancel={() => (removing = null)}
  />
{/if}
