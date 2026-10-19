<script lang="ts">
  import {
    ApiError,
    addDays,
    campaignKeys,
    createCampaign,
    dateKey,
    deleteCampaign,
    fetchCampaignAudience,
    fetchCampaignSettings,
    fetchSegments,
    formatCount,
    formatDateKey,
    formatTime,
    invalidateCampaigns,
    newAttemptKey,
    renderCampaign,
    sendCampaign,
    sendCampaignTest,
    timeZoneLabel,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ConfirmDialog,
    Field,
    Icon,
    Input,
    RadioGroup,
    Select,
    Skeleton,
    Textarea,
    TimeInput,
    cn,
    toast,
    type RadioOption,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { CAMPAIGN_BODY_MAX, CAMPAIGN_SUBJECT_MAX } from '@ocopus/domain/browser';
  import AudienceBreakdown from './AudienceBreakdown.svelte';
  import EmailPreview from './EmailPreview.svelte';
  import type { CampaignsAccess, CampaignsPage } from './access';
  import { m } from '@ocopus/i18n/messages';
  import { minutesOf, rulesInWords, windowLabel } from './format';

  /**
   * The campaign composer (customers-brief §5.7): Audience → Message →
   * Review & send. The audience breakdown, the rendered email and the cost
   * line are the server's. Send mints one attempt key, reused on retry; a
   * schedule is a business-time wall clock inside the send window.
   */
  interface Props {
    page: CampaignsPage;
    access: CampaignsAccess;
    client: PolicyClient;
    /** Preselect a segment (from the segments page). */
    segmentId?: string | null;
  }
  let { page: p, access, client, segmentId: initialSegment = null }: Props = $props();
  const queryClient = useQueryClient();

  type Step = 'audience' | 'message' | 'review';
  const STEPS: readonly { id: Step; label: () => string }[] = [
    { id: 'audience', label: m.campaigns_audience },
    { id: 'message', label: m.campaigns_message },
    { id: 'review', label: m.campaigns_review_send },
  ];
  let step = $state<Step>('audience');
  const stepIndex = $derived(STEPS.findIndex((s) => s.id === step));

  // ——— audience ———
  let target = $state<'all' | 'segment'>('all');
  let segmentId = $state('');
  $effect.pre(() => {
    if (initialSegment) {
      target = 'segment';
      segmentId = initialSegment;
    }
  });
  const chosenSegment = $derived(target === 'segment' && segmentId ? segmentId : null);

  const settingsQ = createQuery(() => ({
    queryKey: campaignKeys.settings(p.businessId),
    queryFn: () => fetchCampaignSettings(client, p.businessId),
  }));
  const segmentsQ = createQuery(() => ({
    queryKey: campaignKeys.segments(p.businessId),
    queryFn: () => fetchSegments(client, p.businessId),
    enabled: access.segments,
  }));
  const audienceQ = createQuery(() => ({
    queryKey: campaignKeys.audience(p.businessId, chosenSegment),
    queryFn: () => fetchCampaignAudience(client, p.businessId, chosenSegment),
    enabled: target === 'all' || !!chosenSegment,
    staleTime: 15_000,
  }));
  const settings = $derived(settingsQ.data);
  const audience = $derived(audienceQ.data ?? null);
  const segments = $derived(segmentsQ.data ?? []);
  const segment = $derived(segments.find((s) => s.id === chosenSegment) ?? null);
  const targetOptions = $derived<RadioOption[]>([
    {
      value: 'all',
      label: m.campaigns_all_active(),
      description: m.campaigns_target_all_desc(),
    },
    {
      value: 'segment',
      label: m.campaigns_target_segment(),
      description: segmentsQ.isError
        ? m.campaigns_target_segment_error()
        : segments.length
          ? m.campaigns_target_segment_desc()
          : m.campaigns_target_segment_none(),
      disabled: segments.length === 0,
    },
  ]);
  const audienceReady = $derived(
    !!audience && audience.willReceive > 0 && !audience.segmentDeleted && !audienceQ.isFetching,
  );
  const zeroReason = $derived.by(() => {
    if (!audience || audience.willReceive > 0) return null;
    if (audience.total === 0) return m.campaigns_zero_empty();
    return m.campaigns_zero_none();
  });

  // ——— message ———
  let name = $state('');
  let subject = $state('');
  let body = $state('');
  let messageTouched = $state(false);
  const messageErrors = $derived.by(() => {
    const e: Partial<Record<'name' | 'subject' | 'body', string>> = {};
    if (!name.trim()) e.name = m.campaigns_err_name();
    if (!subject.trim()) e.subject = m.campaigns_err_subject();
    else if (subject.length > CAMPAIGN_SUBJECT_MAX)
      e.subject = m.campaigns_err_too_long({ max: CAMPAIGN_SUBJECT_MAX });
    if (!body.trim()) e.body = m.campaigns_err_body();
    else if (body.length > CAMPAIGN_BODY_MAX)
      e.body = m.campaigns_err_too_long({ max: formatCount(CAMPAIGN_BODY_MAX) });
    return e;
  });
  const shownMessageErrors = $derived(messageTouched ? messageErrors : {});

  let previewHtml = $state<string | null>(null);
  let previewing = $state(false);
  let previewError = $state<string | null>(null);
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const s = subject;
    const b = body;
    if (step === 'audience') return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      previewing = true;
      try {
        previewHtml = (await renderCampaign(client, p.businessId, { subject: s, body: b || ' ' }))
          .html;
        previewError = null;
      } catch (e) {
        previewError = toPresentedError(e).message;
      } finally {
        previewing = false;
      }
    }, 450);
    return () => clearTimeout(previewTimer);
  });

  // ——— the draft: created when first needed (test or send) ———
  let draft = $state<{ id: string; hash: string } | null>(null);
  const contentHash = $derived(JSON.stringify([name.trim(), subject.trim(), body, chosenSegment]));
  async function ensureDraft(): Promise<string> {
    if (draft && draft.hash === contentHash) return draft.id;
    const stale = draft;
    const created = await createCampaign(client, p.businessId, {
      name: name.trim(),
      subject: subject.trim(),
      body,
      channel: 'email',
      ...(chosenSegment ? { segmentId: chosenSegment } : {}),
    });
    draft = { id: created.campaign.id, hash: contentHash };
    // Edits after a test leave the old draft behind: remove it.
    if (stale) await deleteCampaign(client, p.businessId, stale.id).catch(() => undefined);
    return created.campaign.id;
  }

  let testing = $state(false);
  async function sendTest() {
    messageTouched = true;
    if (testing || Object.keys(messageErrors).length) return;
    testing = true;
    try {
      const id = await ensureDraft();
      const r = await sendCampaignTest(client, p.businessId, id);
      toast.success(m.campaigns_test_sent({ to: r.sentTo }));
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      testing = false;
    }
  }

  // ——— review & send ———
  let when = $state<'now' | 'later'>('now');
  // A clock for the window checks; ticks so a page left open stays honest.
  let clock = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (clock = Date.now()), 30_000);
    return () => clearInterval(t);
  });
  const tz = $derived(settings?.timezone ?? p.timezone);
  const zone = $derived(timeZoneLabel(tz));
  const win = $derived(settings?.settings.sendWindow ?? { start: '10:00', end: '21:00' });
  const todayKey = $derived(dateKey(clock, { timeZone: tz }));
  const nowMinutes = $derived(minutesOf(formatTime(clock, { timeZone: tz })) ?? 0);
  const insideWindow = $derived.by(() => {
    const s = minutesOf(win.start) ?? 600;
    const e = minutesOf(win.end) ?? 1260;
    return nowMinutes >= s && nowMinutes < e;
  });
  let schedDate = $state('');
  let schedTime = $state('');
  // Default: the next half hour at least an hour away, if that is inside
  // today's window; otherwise tomorrow at the window's start.
  $effect.pre(() => {
    if (!schedDate && settings) {
      const s = minutesOf(win.start) ?? 600;
      const e = minutesOf(win.end) ?? 1260;
      const slot = Math.max(s, Math.ceil((nowMinutes + 60) / 30) * 30);
      if (slot < e) {
        schedDate = todayKey;
        schedTime = `${String(Math.floor(slot / 60)).padStart(2, '0')}:${String(slot % 60).padStart(2, '0')}`;
      } else {
        schedDate = addDays(todayKey, 1);
        schedTime = win.start;
      }
    }
  });
  const scheduleError = $derived.by(() => {
    if (when !== 'later') return null;
    if (!schedDate || !schedTime) return m.campaigns_sched_pick();
    const mins = minutesOf(schedTime);
    const s = minutesOf(win.start) ?? 600;
    const e = minutesOf(win.end) ?? 1260;
    if (mins === null || mins < s || mins >= e)
      return m.campaigns_sched_window({ start: win.start, end: win.end });
    if (schedDate < todayKey || (schedDate === todayKey && mins <= nowMinutes))
      return m.campaigns_sched_later();
    return null;
  });
  const sendAt = $derived(
    when === 'later' && schedDate && schedTime ? `${schedDate}T${schedTime}` : undefined,
  );
  const senderComplete = $derived(settings?.senderComplete ?? true);

  // One attempt key per distinct send request; a retry of the same request reuses it.
  let attempt = $state<{ key: string; request: string } | null>(null);
  const request = $derived(JSON.stringify([contentHash, sendAt ?? 'now']));

  let confirmOpen = $state(false);
  let sending = $state(false);
  let sendError = $state<string | null>(null);

  const canSend = $derived(
    !!settings &&
      access.send &&
      senderComplete &&
      audienceReady &&
      Object.keys(messageErrors).length === 0 &&
      (when === 'now' ? insideWindow : !scheduleError),
  );

  async function send() {
    if (sending) return;
    sending = true;
    sendError = null;
    try {
      const id = await ensureDraft();
      if (!attempt || attempt.request !== request) attempt = { key: newAttemptKey(), request };
      const r = await sendCampaign(client, p.businessId, id, {
        idempotencyKey: attempt.key,
        ...(sendAt ? { sendAt } : {}),
      });
      await invalidateCampaigns(queryClient, p.businessId);
      confirmOpen = false;
      toast.success(
        r.campaign.status === 'scheduled'
          ? m.campaigns_toast_scheduled({ name: r.campaign.name })
          : m.campaigns_toast_on_way({ name: r.campaign.name }),
      );
      await goto(`${p.tenant}/campaigns/${id}`, { replaceState: true });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CAMPAIGN_ALREADY_SENDING' && draft) {
        // Another press won: show its status, no error (00 §8).
        await invalidateCampaigns(queryClient, p.businessId);
        await goto(`${p.tenant}/campaigns/${draft.id}`, { replaceState: true });
        return;
      }
      sendError = toPresentedError(e).message;
      confirmOpen = false;
    } finally {
      sending = false;
    }
  }

  function next() {
    if (step === 'audience' && audienceReady) step = 'message';
    else if (step === 'message') {
      messageTouched = true;
      if (Object.keys(messageErrors).length === 0) step = 'review';
    }
  }

  const leftToday = $derived(audience ? audience.leftToday : null);
  const costLine = $derived.by(() => {
    if (!audience) return null;
    const n = audience.willReceive;
    if (when === 'later') return m.campaigns_cost_later({ count: n, shown: formatCount(n) });
    return m.campaigns_cost_now({
      count: n,
      shown: formatCount(n),
      left: formatCount(leftToday ?? 0),
      cap: formatCount(audience.dailyCap),
    });
  });
  const overCap = $derived(when === 'now' && !!audience && audience.willReceive > (leftToday ?? 0));
  const whenWords = $derived(
    when === 'now' ? '' : sendAt ? `${formatDateKey(schedDate)}, ${schedTime} ${zone}` : '',
  );
  const audienceWords = $derived(segment ? segment.name : m.campaigns_all_active());
</script>

<div class="flex flex-col gap-8">
  <ol class="flex flex-wrap items-center gap-x-6 gap-y-2" aria-label={m.campaigns_steps()}>
    {#each STEPS as s, i (s.id)}
      {@const state = i < stepIndex ? 'done' : i === stepIndex ? 'current' : 'upcoming'}
      <li class="flex items-center gap-2" aria-current={state === 'current' ? 'step' : undefined}>
        <span
          class={cn(
            'flex size-6 items-center justify-center rounded-full text-xs font-semibold tabular-nums',
            state === 'current' && 'bg-primary text-primary-foreground',
            state === 'done' && 'bg-foreground/80 text-background',
            state === 'upcoming' && 'border border-border text-muted-foreground',
          )}
          aria-hidden="true"
          >{#if state === 'done'}<Icon name="check" size={16} />{:else}{i + 1}{/if}</span
        >
        {#if state === 'done'}
          <Button
            variant="link"
            class="min-h-11 px-1 text-sm text-foreground"
            onclick={() => (step = s.id)}
            >{s.label()}<span class="sr-only"> {m.campaigns_step_done()}</span></Button
          >
        {:else}
          <span
            class={cn(
              'text-sm',
              state === 'current' ? 'font-medium text-foreground' : 'text-muted-foreground',
            )}>{s.label()}</span
          >
        {/if}
      </li>
    {/each}
  </ol>

  {#if step === 'audience'}
    <section
      class="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_22rem]"
      aria-labelledby="aud-h"
    >
      <div class="flex min-w-0 flex-col gap-6">
        <div class="flex flex-col gap-1">
          <h2 id="aud-h" class="text-base font-semibold text-foreground">
            {m.campaigns_who_title()}
          </h2>
          <p class="text-sm leading-6 text-muted-foreground">
            {m.campaigns_who_body()}
          </p>
        </div>
        <Field.Root>
          <Field.Label class="sr-only">{m.campaigns_audience()}</Field.Label>
          <RadioGroup bind:value={target} options={targetOptions} />
        </Field.Root>
        {#if target === 'segment'}
          <Field.Root>
            <Field.Label>{m.campaigns_segment()}</Field.Label>
            <Select
              bind:value={segmentId}
              placeholder={m.campaigns_pick_segment()}
              options={segments.map((s) => ({ value: s.id, label: s.name }))}
            />
            {#if segment}
              <Field.Description>{rulesInWords(segment.rules, p.currency)}</Field.Description>
            {/if}
          </Field.Root>
        {/if}
      </div>
      <div class="flex flex-col gap-4 lg:border-l lg:pl-10">
        {#if audienceQ.isError}
          <Alert tone="destructive" title={m.campaigns_audience_error()}>
            {toPresentedError(audienceQ.error).message}
            <Button variant="link" class="px-1" onclick={() => audienceQ.refetch()}
              >{m.common_retry()}</Button
            >
          </Alert>
        {:else if target === 'segment' && !chosenSegment}
          <p class="text-sm text-muted-foreground">{m.campaigns_pick_segment_hint()}</p>
        {:else}
          <AudienceBreakdown
            {audience}
            loading={audienceQ.isFetching}
            frequency={settings?.settings.frequencyCap ?? null}
          />
          {#if zeroReason}<p class="text-sm leading-6 text-muted-foreground">{zeroReason}</p>{/if}
        {/if}
      </div>
    </section>
  {:else if step === 'message'}
    <section
      class="grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"
      aria-labelledby="msg-h"
    >
      <div class="flex min-w-0 flex-col gap-6">
        <div class="flex flex-col gap-1">
          <h2 id="msg-h" class="text-base font-semibold text-foreground">
            {m.campaigns_write_title()}
          </h2>
          <p class="text-sm leading-6 text-muted-foreground">
            {m.campaigns_write_hint()}
          </p>
        </div>
        <Field.Root invalid={!!shownMessageErrors.name} required>
          <Field.Label>{m.campaigns_name_label()}</Field.Label>
          <Input bind:value={name} maxlength={120} placeholder={m.campaigns_name_placeholder()} />
          <Field.Description>{m.campaigns_name_hint()}</Field.Description>
          {#if shownMessageErrors.name}<Field.Error>{shownMessageErrors.name}</Field.Error>{/if}
        </Field.Root>
        <Field.Root invalid={!!shownMessageErrors.subject} required>
          <Field.Label>{m.campaigns_subject()}</Field.Label>
          <Input
            bind:value={subject}
            maxlength={CAMPAIGN_SUBJECT_MAX}
            placeholder={m.campaigns_subject_placeholder()}
          />
          <Field.Description>{subject.length} / {CAMPAIGN_SUBJECT_MAX}</Field.Description>
          {#if shownMessageErrors.subject}<Field.Error>{shownMessageErrors.subject}</Field.Error
            >{/if}
        </Field.Root>
        <Field.Root invalid={!!shownMessageErrors.body} required>
          <Field.Label>{m.campaigns_message()}</Field.Label>
          <Textarea bind:value={body} rows={10} maxlength={CAMPAIGN_BODY_MAX} />
          <Field.Description>{m.campaigns_footer_hint()}</Field.Description>
          {#if shownMessageErrors.body}<Field.Error>{shownMessageErrors.body}</Field.Error>{/if}
        </Field.Root>
        <div>
          <Button variant="outline" onclick={sendTest} disabled={testing}
            ><Icon name="send" size={16} />{testing
              ? m.campaigns_sending_test()
              : m.campaigns_send_test()}</Button
          >
        </div>
      </div>
      <div class="flex min-w-0 flex-col gap-3">
        {#if previewError}
          <Alert tone="destructive" title={m.campaigns_preview_error()}>{previewError}</Alert>
        {/if}
        <EmailPreview
          html={previewHtml}
          {subject}
          fromName={settings?.effectiveFromName ?? p.businessName}
          loading={previewing}
        />
      </div>
    </section>
  {:else if settingsQ.isError}
    <Alert tone="destructive" title={m.campaigns_settings_error()}>
      {toPresentedError(settingsQ.error).message}
      <Button variant="link" class="px-1" onclick={() => settingsQ.refetch()}
        >{m.common_retry()}</Button
      >
    </Alert>
  {:else if !settings}
    <Skeleton class="h-40 w-full max-w-xl" />
  {:else}
    <section
      class="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_22rem]"
      aria-labelledby="rev-h"
    >
      <div class="flex min-w-0 flex-col gap-6">
        <h2 id="rev-h" class="text-base font-semibold text-foreground">
          {m.campaigns_when_title()}
        </h2>
        {#if !senderComplete}
          <Alert tone="warning" title={m.campaigns_address_first()}>
            {m.campaigns_address_why()}
            <Button variant="link" class="px-1" href={`${p.tenant}/campaigns/settings`}
              >{m.campaigns_open_sending()}</Button
            >
          </Alert>
        {/if}
        <Field.Root>
          <Field.Label class="sr-only">{m.campaigns_when()}</Field.Label>
          <RadioGroup
            bind:value={when}
            options={[
              {
                value: 'now',
                label: m.campaigns_send_now(),
                description: insideWindow
                  ? m.campaigns_starts_soon()
                  : m.campaigns_outside_window({ start: win.start, end: win.end }),
                disabled: !insideWindow,
              },
              {
                value: 'later',
                label: m.campaigns_schedule(),
                description: m.campaigns_schedule_hint({ window: windowLabel(win), zone }),
              },
            ]}
          />
        </Field.Root>
        {#if when === 'later'}
          <div class="flex flex-wrap items-start gap-4">
            <Field.Root invalid={!!scheduleError} class="w-44">
              <Field.Label>{m.campaigns_date()}</Field.Label>
              <Input type="date" bind:value={schedDate} min={todayKey} />
            </Field.Root>
            <Field.Root invalid={!!scheduleError} class="w-36">
              <Field.Label>{m.campaigns_time_zone({ zone })}</Field.Label>
              <TimeInput bind:value={schedTime} min={win.start} max={win.end} />
              {#if scheduleError}<Field.Error>{scheduleError}</Field.Error>{/if}
            </Field.Root>
          </div>
        {/if}
        {#if sendError}<Alert tone="destructive" title={m.campaigns_send_error()}>{sendError}</Alert
          >{/if}
      </div>
      <aside
        class="flex flex-col gap-4 rounded-xl border bg-card p-5"
        aria-label={m.campaigns_summary()}
      >
        <dl class="flex flex-col gap-3 text-sm">
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.campaigns_channel()}</dt>
            <dd class="text-foreground">{m.campaigns_email()}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.campaigns_audience()}</dt>
            <dd class="truncate text-right text-foreground">{audienceWords}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.campaigns_recipients()}</dt>
            <dd class="text-foreground tabular-nums">
              {#if audience}{formatCount(audience.willReceive)}{:else}<Skeleton
                  class="h-4 w-10"
                />{/if}
            </dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.campaigns_subject()}</dt>
            <dd class="truncate text-right text-foreground">{subject}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.campaigns_when()}</dt>
            <dd class="text-right text-foreground">
              {when === 'now' ? m.campaigns_now() : whenWords || '—'}
            </dd>
          </div>
        </dl>
        {#if costLine}
          <p
            class="border-t pt-3 text-sm text-muted-foreground tabular-nums"
            data-testid="cost-line"
          >
            {costLine}
          </p>
        {/if}
        {#if overCap}
          <p class="text-sm leading-6 text-muted-foreground">
            {m.campaigns_over_cap({ start: win.start })}
          </p>
        {/if}
      </aside>
    </section>
  {/if}

  <div class="flex items-center justify-between gap-3 border-t pt-5">
    {#if stepIndex > 0}
      <Button variant="ghost" onclick={() => (step = STEPS[stepIndex - 1]?.id ?? 'audience')}
        ><Icon name="arrow-left" size={16} />{m.common_back()}</Button
      >
    {:else}
      <Button variant="ghost" href={`${p.tenant}/campaigns`}>{m.common_cancel()}</Button>
    {/if}
    {#if step !== 'review'}
      <Button onclick={next} disabled={step === 'audience' && !audienceReady}
        >{m.campaigns_next()}<Icon name="arrow-right" size={16} /></Button
      >
    {:else}
      <Button onclick={() => (confirmOpen = true)} disabled={!canSend}
        ><Icon name="send" size={16} />{when === 'now'
          ? m.common_send()
          : m.campaigns_schedule()}</Button
      >
    {/if}
  </div>
</div>

<ConfirmDialog
  bind:open={confirmOpen}
  title={when === 'now' ? m.campaigns_confirm_now_title() : m.campaigns_confirm_later_title()}
  description={when === 'now'
    ? m.campaigns_confirm_now_body({
        count: audience ? formatCount(audience.willReceive) : '…',
      })
    : m.campaigns_confirm_later_body({
        count: audience ? formatCount(audience.willReceive) : '…',
        when: whenWords,
      })}
  confirmLabel={when === 'now'
    ? m.campaigns_confirm_send({ count: audience ? formatCount(audience.willReceive) : '' })
    : m.campaigns_schedule()}
  busy={sending}
  onConfirm={send}
/>
