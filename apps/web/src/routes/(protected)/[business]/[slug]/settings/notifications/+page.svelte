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
    Button,
    Checkbox,
    ConfirmDialog,
    DropdownMenu,
    ErrorState,
    Field,
    FormSkeleton,
    Icon,
    IconButton,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    Section,
    SettingRow,
    SettingsGroup,
    StatusBadge,
    Switch,
    TimeInput,
    toast,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';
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
   *
   * UI-4f: the summary is a `SettingsGroup` (send time and lines show only
   * while it is on), the recipients a `Section` list with "Add recipient"
   * in its title row (or the first-run state). "Send me a test" shows only
   * when you can get one; otherwise the row says how. No server words.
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

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_notifications()} description={m.settings_notif_lead()} />

  {#if settings.isError && !settings.data}
    <ErrorState
      level={3}
      title={m.settings_section_error_title({ what: m.settings_notif_noun_settings() })}
      message={m.settings_section_error_body({
        message: toPresentedError(settings.error).message,
      })}
      onRetry={() => settings.refetch()}
      retrying={settings.isFetching}
      class="items-start text-left"
    />
  {:else}
    {#if !form.loaded || !form.draft || !s}
      <FormSkeleton rows={3} toggles />
    {:else}
      {@const d = form.draft}
      {@const ro = !canEdit}
      {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
      <ConflictAlert {form} />
      <div data-summary-settings>
        <SettingsGroup
          id="daily-summary"
          title={m.settings_notif_daily_summary()}
          description={m.settings_notif_daily_desc()}
        >
          <SettingRow
            label={whatsappOnPlan
              ? m.settings_feature_daily_summary()
              : m.settings_feature_daily_summary_email()}
            description={whatsappOnPlan
              ? m.settings_notif_whatsapp_desc()
              : m.settings_notif_email_desc()}
          >
            {#snippet control()}
              <Switch bind:checked={d.enabled} disabled={ro} />
            {/snippet}
          </SettingRow>
          {#if d.enabled}
            <SettingRow
              indent
              label={m.settings_notif_send_at()}
              description={errors.sendAt
                ? undefined
                : m.settings_notif_send_at_hint({ time: clockLabel(d.sendAt), zone })}
              error={errors.sendAt}
            >
              {#snippet control()}
                <TimeInput bind:value={d.sendAt} step={900} disabled={ro} class="w-36" />
              {/snippet}
            </SettingRow>
            <SettingRow
              indent
              layout="stacked"
              label={m.settings_notif_include()}
              error={errors.sections}
            >
              {#snippet control()}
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
              {/snippet}
            </SettingRow>
          {/if}
          <SettingRow
            label={m.settings_u4o_notif_try()}
            description={mine || !recipients.data
              ? m.settings_u4o_notif_try_desc()
              : m.settings_notif_test_hint()}
          >
            {#snippet control()}
              <div class="flex flex-wrap items-center justify-end gap-2">
                <Button variant="outline" size="sm" onclick={() => (previewOpen = true)}>
                  <Icon name="eye" size={16} />{m.settings_notif_preview()}
                </Button>
                {#if mine}
                  <Button variant="outline" size="sm" onclick={sendTest} loading={testing}>
                    <Icon name="send" size={16} />{m.settings_notif_send_test()}
                  </Button>
                {/if}
              </div>
            {/snippet}
          </SettingRow>
          {#snippet footnote()}
            {#if !whatsappOnPlan}
              <p class="flex flex-wrap items-center gap-x-2" data-plan-line>
                <Icon name="lock" size={16} />
                <span>{m.settings_notif_plan_line()}</span>
                {#if ws.access.isOwner && ws.access.sections.billing.read}
                  <a
                    href="{ws.base}/billing"
                    class="inline-flex min-h-10 items-center text-primary underline underline-offset-4"
                    >{m.settings_see_plans()}</a
                  >
                {/if}
              </p>
            {:else if !whatsappAvailable}
              {m.settings_u4o_notif_no_whatsapp()}
            {/if}
          {/snippet}
        </SettingsGroup>
      </div>
    {/if}

    <Section
      id="recipients"
      title={m.settings_notif_recipients()}
      description={m.settings_notif_recipients_desc()}
      loading={(!recipients.data || !s) && !recipients.isError}
      error={recipients.isError && !recipients.data
        ? {
            message: toPresentedError(recipients.error).message,
            onRetry: () => recipients.refetch(),
            retrying: recipients.isFetching,
          }
        : null}
    >
      {#snippet actions()}
        {#if recipients.data}
          <span class="text-sm text-muted-foreground tabular-nums" data-recipient-count
            >{m.settings_notif_used_of({ used, cap })}</span
          >
        {/if}
        {#if canEdit && list.length > 0}
          <Button variant="outline" size="sm" onclick={openAdd} disabled={full}>
            <Icon name="user-add" size={16} />{m.settings_notif_add()}
          </Button>
        {/if}
      {/snippet}
      {#if !recipients.data || !s}
        <ListSkeleton rows={2} mark="round" />
      {:else if list.length === 0}
        <PageEmpty
          kind="first-run"
          icon="notifications"
          title={m.settings_notif_empty_title()}
          description={whatsappOnPlan
            ? m.settings_notif_empty_whatsapp()
            : m.settings_notif_empty_email()}
          action={canEdit
            ? { label: m.settings_notif_add(), icon: 'user-add', onclick: openAdd }
            : null}
        />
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
                  <span class="font-medium break-words text-foreground">{r.name}</span>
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
                <StatusBadge
                  tone={status.tone}
                  label={status.label}
                  class="hidden sm:inline-flex"
                />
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
      {/if}
      {#snippet footnote()}
        {#if canEdit && full}{m.settings_notif_cap({ cap })}{/if}
      {/snippet}
    </Section>

    <SettingsSave {forms} />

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
</div>
