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
  const STEPS: readonly { id: Step; label: string }[] = [
    { id: 'audience', label: 'Audience' },
    { id: 'message', label: 'Message' },
    { id: 'review', label: 'Review & send' },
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
      label: 'All active customers',
      description: 'Everyone who agreed to hear from you.',
    },
    {
      value: 'segment',
      label: 'A segment',
      description: segmentsQ.isError
        ? 'Couldn’t load segments.'
        : segments.length
          ? 'Only customers who match a segment’s rules.'
          : 'Make a segment first, under Segments.',
      disabled: segments.length === 0,
    },
  ]);
  const audienceReady = $derived(
    !!audience && audience.willReceive > 0 && !audience.segmentDeleted && !audienceQ.isFetching,
  );
  const zeroReason = $derived.by(() => {
    if (!audience || audience.willReceive > 0) return null;
    if (audience.total === 0) return 'Nobody is in this audience yet.';
    return 'Nobody in this audience can receive it: they have no email consent, unsubscribed, have no email address, or were contacted recently.';
  });

  // ——— message ———
  let name = $state('');
  let subject = $state('');
  let body = $state('');
  let messageTouched = $state(false);
  const messageErrors = $derived.by(() => {
    const e: Partial<Record<'name' | 'subject' | 'body', string>> = {};
    if (!name.trim()) e.name = 'Name it so you can find it later.';
    if (!subject.trim()) e.subject = 'Write a subject line.';
    else if (subject.length > CAMPAIGN_SUBJECT_MAX)
      e.subject = `Keep it under ${CAMPAIGN_SUBJECT_MAX} characters.`;
    if (!body.trim()) e.body = 'Write the message.';
    else if (body.length > CAMPAIGN_BODY_MAX)
      e.body = `Keep it under ${formatCount(CAMPAIGN_BODY_MAX)} characters.`;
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
      toast.success(`Test sent to ${r.sentTo}`);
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
    if (!schedDate || !schedTime) return 'Pick a date and a time.';
    const m = minutesOf(schedTime);
    const s = minutesOf(win.start) ?? 600;
    const e = minutesOf(win.end) ?? 1260;
    if (m === null || m < s || m >= e) return `Emails go out between ${win.start} and ${win.end}.`;
    if (schedDate < todayKey || (schedDate === todayKey && m <= nowMinutes))
      return 'Pick a time later than now.';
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
          ? `${r.campaign.name} is scheduled`
          : `${r.campaign.name} is on its way`,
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
    const base = `Sends ${formatCount(n)} email${n === 1 ? '' : 's'}`;
    if (when === 'later') return `${base} · checked again for consent when it goes out`;
    return `${base} · ${formatCount(leftToday ?? 0)} left of today’s ${formatCount(audience.dailyCap)}`;
  });
  const overCap = $derived(when === 'now' && !!audience && audience.willReceive > (leftToday ?? 0));
  const whenWords = $derived(
    when === 'now' ? 'now' : sendAt ? `${formatDateKey(schedDate)}, ${schedTime} ${zone}` : '',
  );
  const audienceWords = $derived(segment ? segment.name : 'All active customers');
</script>

<div class="flex flex-col gap-8">
  <ol class="flex flex-wrap items-center gap-x-6 gap-y-2" aria-label="Steps">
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
            onclick={() => (step = s.id)}>{s.label}<span class="sr-only"> (done)</span></Button
          >
        {:else}
          <span
            class={cn(
              'text-sm',
              state === 'current' ? 'font-medium text-foreground' : 'text-muted-foreground',
            )}>{s.label}</span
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
          <h2 id="aud-h" class="text-base font-semibold text-foreground">Who should get it?</h2>
          <p class="text-sm leading-6 text-muted-foreground">
            Only customers with email consent receive marketing. Consent is checked again for each
            person when the email goes out.
          </p>
        </div>
        <Field.Root>
          <Field.Label class="sr-only">Audience</Field.Label>
          <RadioGroup bind:value={target} options={targetOptions} />
        </Field.Root>
        {#if target === 'segment'}
          <Field.Root>
            <Field.Label>Segment</Field.Label>
            <Select
              bind:value={segmentId}
              placeholder="Pick a segment"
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
          <Alert tone="destructive" title="Couldn’t count the audience">
            {toPresentedError(audienceQ.error).message}
            <Button variant="link" class="px-1" onclick={() => audienceQ.refetch()}>Retry</Button>
          </Alert>
        {:else if target === 'segment' && !chosenSegment}
          <p class="text-sm text-muted-foreground">Pick a segment to see who would get it.</p>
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
          <h2 id="msg-h" class="text-base font-semibold text-foreground">Write the email</h2>
          <p class="text-sm leading-6 text-muted-foreground">
            Plain text. Leave a blank line between paragraphs; use **bold** and [a link](https://…).
          </p>
        </div>
        <Field.Root invalid={!!shownMessageErrors.name} required>
          <Field.Label>Campaign name</Field.Label>
          <Input bind:value={name} maxlength={120} placeholder="Diwali thali week" />
          <Field.Description>Only your team sees this.</Field.Description>
          {#if shownMessageErrors.name}<Field.Error>{shownMessageErrors.name}</Field.Error>{/if}
        </Field.Root>
        <Field.Root invalid={!!shownMessageErrors.subject} required>
          <Field.Label>Subject</Field.Label>
          <Input
            bind:value={subject}
            maxlength={CAMPAIGN_SUBJECT_MAX}
            placeholder="The Diwali thali is back"
          />
          <Field.Description>{subject.length} / {CAMPAIGN_SUBJECT_MAX}</Field.Description>
          {#if shownMessageErrors.subject}<Field.Error>{shownMessageErrors.subject}</Field.Error
            >{/if}
        </Field.Root>
        <Field.Root invalid={!!shownMessageErrors.body} required>
          <Field.Label>Message</Field.Label>
          <Textarea bind:value={body} rows={10} maxlength={CAMPAIGN_BODY_MAX} />
          <Field.Description
            >The footer with your address and an unsubscribe link is added to every email.</Field.Description
          >
          {#if shownMessageErrors.body}<Field.Error>{shownMessageErrors.body}</Field.Error>{/if}
        </Field.Root>
        <div>
          <Button variant="outline" onclick={sendTest} disabled={testing}
            ><Icon name="send" size={16} />{testing ? 'Sending test…' : 'Send a test to me'}</Button
          >
        </div>
      </div>
      <div class="flex min-w-0 flex-col gap-3">
        {#if previewError}
          <Alert tone="destructive" title="Couldn’t show the email">{previewError}</Alert>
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
    <Alert tone="destructive" title="Couldn’t load your sending settings">
      {toPresentedError(settingsQ.error).message}
      <Button variant="link" class="px-1" onclick={() => settingsQ.refetch()}>Retry</Button>
    </Alert>
  {:else if !settings}
    <Skeleton class="h-40 w-full max-w-xl" />
  {:else}
    <section
      class="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_22rem]"
      aria-labelledby="rev-h"
    >
      <div class="flex min-w-0 flex-col gap-6">
        <h2 id="rev-h" class="text-base font-semibold text-foreground">When should it go out?</h2>
        {#if !senderComplete}
          <Alert tone="warning" title="Add your postal address first">
            Every marketing email shows the business address in its footer.
            <Button variant="link" class="px-1" href={`${p.tenant}/campaigns/settings`}
              >Open Sending</Button
            >
          </Alert>
        {/if}
        <Field.Root>
          <Field.Label class="sr-only">When</Field.Label>
          <RadioGroup
            bind:value={when}
            options={[
              {
                value: 'now',
                label: 'Send now',
                description: insideWindow
                  ? 'Starts within a minute.'
                  : `Emails go out between ${win.start} and ${win.end}. Schedule it instead.`,
                disabled: !insideWindow,
              },
              {
                value: 'later',
                label: 'Schedule',
                description: `Pick a time between ${windowLabel(win)} (${zone}).`,
              },
            ]}
          />
        </Field.Root>
        {#if when === 'later'}
          <div class="flex flex-wrap items-start gap-4">
            <Field.Root invalid={!!scheduleError} class="w-44">
              <Field.Label>Date</Field.Label>
              <Input type="date" bind:value={schedDate} min={todayKey} />
            </Field.Root>
            <Field.Root invalid={!!scheduleError} class="w-36">
              <Field.Label>Time ({zone})</Field.Label>
              <TimeInput bind:value={schedTime} min={win.start} max={win.end} />
              {#if scheduleError}<Field.Error>{scheduleError}</Field.Error>{/if}
            </Field.Root>
          </div>
        {/if}
        {#if sendError}<Alert tone="destructive" title="Couldn’t send it">{sendError}</Alert>{/if}
      </div>
      <aside class="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-label="Summary">
        <dl class="flex flex-col gap-3 text-sm">
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">Channel</dt>
            <dd class="text-foreground">Email</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">Audience</dt>
            <dd class="truncate text-right text-foreground">{audienceWords}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">Recipients</dt>
            <dd class="text-foreground tabular-nums">
              {#if audience}{formatCount(audience.willReceive)}{:else}<Skeleton
                  class="h-4 w-10"
                />{/if}
            </dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">Subject</dt>
            <dd class="truncate text-right text-foreground">{subject}</dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">When</dt>
            <dd class="text-right text-foreground">{when === 'now' ? 'Now' : whenWords || '—'}</dd>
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
            More than today’s limit: the rest go out from {win.start} tomorrow.
          </p>
        {/if}
      </aside>
    </section>
  {/if}

  <div class="flex items-center justify-between gap-3 border-t pt-5">
    {#if stepIndex > 0}
      <Button variant="ghost" onclick={() => (step = STEPS[stepIndex - 1]?.id ?? 'audience')}
        ><Icon name="arrow-left" size={16} />Back</Button
      >
    {:else}
      <Button variant="ghost" href={`${p.tenant}/campaigns`}>Cancel</Button>
    {/if}
    {#if step !== 'review'}
      <Button onclick={next} disabled={step === 'audience' && !audienceReady}
        >Next<Icon name="arrow-right" size={16} /></Button
      >
    {:else}
      <Button onclick={() => (confirmOpen = true)} disabled={!canSend}
        ><Icon name="send" size={16} />{when === 'now' ? 'Send' : 'Schedule'}</Button
      >
    {/if}
  </div>
</div>

<ConfirmDialog
  bind:open={confirmOpen}
  title={when === 'now' ? 'Send this campaign now?' : 'Schedule this campaign?'}
  description={`Email to ${audience ? formatCount(audience.willReceive) : '…'} customers ${when === 'now' ? 'now' : `on ${whenWords}`}. Emails can’t be recalled once they go out.`}
  confirmLabel={when === 'now'
    ? `Send ${audience ? formatCount(audience.willReceive) : ''} emails`
    : 'Schedule'}
  busy={sending}
  onConfirm={send}
/>
