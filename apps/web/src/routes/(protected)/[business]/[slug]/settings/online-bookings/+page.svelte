<script lang="ts">
  import {
    fetchOnlineBookingSettings,
    onlineBookingKeys,
    saveOnlineBookingSettings,
    toPresentedError,
    type OnlineBookingSettingsResponse,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    ONLINE_BOOKING_LIMITS,
    ONLINE_BOOKING_SLOT_STEPS,
    type OnlineBookingMode,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    CopyButton,
    Field,
    Icon,
    Input,
    QrCode,
    RadioGroup,
    Select,
    Switch,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { minutesWords } from '$lib/bookings/words';
  import { publicEnv } from '$lib/env';
  import { absoluteGuestLink } from '$lib/guest-host';
  import LanguageName from '$lib/i18n/LanguageName.svelte';
  import { slot } from '$lib/i18n/rich';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import { downloadQrPng } from '$lib/settings/online/qr-png';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';

  /**
   * Settings › Online bookings (consumer-pages-plan v2 §8, CX12; API CX11):
   * whether guests can book a table from the guest pages, how a booking is
   * confirmed (a request staff confirm, or booked on the spot), the times
   * offered (from the opening hours, every 15/30/60 minutes, with notice,
   * how far ahead and the last booking before closing), party sizes and the
   * caps, the guest cancel cut-off, a note for the booking page in each
   * guest language, and the booking link with its QR to print.
   *
   * Owners and managers, on businesses with Reservations on. Off by
   * default. A failed load shows the error and no form, never defaults.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const access = $derived(ws.access.sections['online-bookings']);
  const L = ONLINE_BOOKING_LIMITS;
  const forms = new PageForms();

  const query = createQuery(() => ({
    queryKey: onlineBookingKeys.settings(ws.businessId),
    queryFn: () => fetchOnlineBookingSettings(ws.client, ws.businessId),
    staleTime: 0,
    enabled: access.read,
  }));

  interface Draft {
    enabled: boolean;
    mode: OnlineBookingMode;
    slotMinutes: string;
    durationMinutes: string;
    leadMinutes: string;
    maxDaysAhead: string;
    lastSeatingMinutes: string;
    minPartySize: string;
    maxPartySize: string;
    maxBookingsPerSlot: string;
    maxCoversPerSlot: string;
    maxPerPhonePerDay: string;
    cancelCutoffMinutes: string;
    note: string;
    noteHi: string;
    noteMr: string;
  }
  const toDraft = (r: OnlineBookingSettingsResponse): Draft => {
    const s = r.settings;
    return {
      enabled: s.enabled,
      mode: s.mode,
      slotMinutes: String(s.slotMinutes),
      durationMinutes: String(s.durationMinutes),
      leadMinutes: String(s.leadMinutes),
      maxDaysAhead: String(s.maxDaysAhead),
      lastSeatingMinutes: String(s.lastSeatingMinutes),
      minPartySize: String(s.minPartySize),
      maxPartySize: String(s.maxPartySize),
      maxBookingsPerSlot: String(s.maxBookingsPerSlot),
      maxCoversPerSlot: s.maxCoversPerSlot === null ? '' : String(s.maxCoversPerSlot),
      maxPerPhonePerDay: String(s.maxPerPhonePerDay),
      cancelCutoffMinutes: String(s.cancelCutoffMinutes),
      note: s.note ?? '',
      noteHi: s.noteTranslations?.hi ?? '',
      noteMr: s.noteTranslations?.mr ?? '',
    };
  };

  const whole = (v: string, min: number, max: number): number | null => {
    const t = v.trim();
    if (!/^\d+$/.test(t)) return null;
    const n = Number(t);
    return n >= min && n <= max ? n : null;
  };

  const form = forms.add(
    new SectionForm<Draft>({
      label: m.settings_rail_online_bookings,
      seed: () => (query.data ? toDraft(query.data) : null),
      editable: () => access.write,
      validate: (d) => {
        const e: Record<string, string> = {};
        const min = whole(d.minPartySize, 1, L.partySizeMax);
        const max = whole(d.maxPartySize, 1, L.partySizeMax);
        if (min === null) e.minPartySize = m.settings_booking_err_party({ max: L.partySizeMax });
        if (max === null) e.maxPartySize = m.settings_booking_err_party({ max: L.partySizeMax });
        if (min !== null && max !== null && min > max)
          e.maxPartySize = m.settings_booking_err_party_order();
        if (whole(d.maxBookingsPerSlot, 1, L.perSlotMax) === null)
          e.maxBookingsPerSlot = m.settings_booking_err_number({ min: 1, max: L.perSlotMax });
        if (d.maxCoversPerSlot.trim() && whole(d.maxCoversPerSlot, 1, L.coversPerSlotMax) === null)
          e.maxCoversPerSlot = m.settings_booking_err_number({ min: 1, max: L.coversPerSlotMax });
        if (whole(d.maxPerPhonePerDay, 1, L.perPhonePerDayMax) === null)
          e.maxPerPhonePerDay = m.settings_booking_err_number({ min: 1, max: L.perPhonePerDayMax });
        return e;
      },
      save: async (d) => {
        const note = d.note.trim();
        const saved = await saveOnlineBookingSettings(ws.client, ws.businessId, {
          enabled: d.enabled,
          mode: d.mode,
          slotMinutes: Number(d.slotMinutes) as 15 | 30 | 60,
          durationMinutes: Number(d.durationMinutes),
          leadMinutes: Number(d.leadMinutes),
          maxDaysAhead: Number(d.maxDaysAhead),
          lastSeatingMinutes: Number(d.lastSeatingMinutes),
          minPartySize: Number(d.minPartySize.trim()),
          maxPartySize: Number(d.maxPartySize.trim()),
          maxBookingsPerSlot: Number(d.maxBookingsPerSlot.trim()),
          maxCoversPerSlot: d.maxCoversPerSlot.trim() ? Number(d.maxCoversPerSlot.trim()) : null,
          maxPerPhonePerDay: Number(d.maxPerPhonePerDay.trim()),
          cancelCutoffMinutes: Number(d.cancelCutoffMinutes),
          note: note || null,
          noteTranslations: note ? { hi: d.noteHi.trim(), mr: d.noteMr.trim() } : null,
          expectedVersion: query.data?.version ?? 0,
        });
        ws.queryClient.setQueryData(onlineBookingKeys.settings(ws.businessId), saved);
        return toDraft(saved);
      },
      refetch: () => query.refetch(),
    }),
  );

  /** A preset list, with the saved value kept when it isn't one of them. */
  function choices(values: readonly number[], current: string, label: (n: number) => string) {
    const n = Number(current);
    const all =
      values.includes(n) || !Number.isFinite(n)
        ? [...values]
        : [...values, n].sort((a, b) => a - b);
    return all.map((v) => ({ value: String(v), label: label(v) }));
  }
  const d0 = $derived(form.draft);
  const stepOptions = $derived(
    ONLINE_BOOKING_SLOT_STEPS.map((v) => ({
      value: String(v),
      label: m.settings_booking_every({ duration: minutesWords(v) }),
    })),
  );
  const durationOptions = $derived(
    choices([45, 60, 75, 90, 105, 120, 150, 180, 240], d0?.durationMinutes ?? '90', (v) =>
      minutesWords(v),
    ),
  );
  const leadOptions = $derived(
    choices([0, 30, 60, 120, 180, 360, 720, 1440, 2880], d0?.leadMinutes ?? '60', (v) =>
      v === 0
        ? m.settings_booking_lead_none()
        : m.settings_booking_ahead({ duration: minutesWords(v) }),
    ),
  );
  const daysOptions = $derived(
    choices([7, 14, 30, 60, 90], d0?.maxDaysAhead ?? '30', (v) =>
      m.settings_booking_days_ahead({ count: v }),
    ),
  );
  const lastSeatingOptions = $derived(
    choices([0, 30, 45, 60, 90, 120], d0?.lastSeatingMinutes ?? '60', (v) =>
      v === 0
        ? m.settings_booking_last_until_close()
        : m.settings_booking_before_close({ duration: minutesWords(v) }),
    ),
  );
  const cutoffOptions = $derived(
    choices([0, 30, 60, 120, 180, 360, 720, 1440, 2880], d0?.cancelCutoffMinutes ?? '120', (v) =>
      v === 0
        ? m.settings_booking_cancel_any_time()
        : m.settings_booking_before_time({ duration: minutesWords(v) }),
    ),
  );
  const modeOptions = $derived([
    {
      value: 'request',
      label: m.settings_booking_mode_request(),
      description: m.settings_booking_mode_request_desc(),
    },
    {
      value: 'instant',
      label: m.settings_booking_mode_instant(),
      description: m.settings_booking_mode_instant_desc(),
    },
  ]);

  // On the guest domain when one is set (PR D1), else this origin.
  const bookingUrl = $derived(absoluteGuestLink(`/order-online/${ws.slug}/book`));
  let qrWrap = $state<HTMLElement | null>(null);
  async function downloadQr() {
    const svg = qrWrap?.querySelector('svg');
    if (!svg) return;
    try {
      await downloadQrPng(svg, `${ws.slug}-book-a-table-qr.png`);
    } catch (error) {
      toast.error((error as Error).message);
    }
  }

  const fe = $derived(form.visibleErrors);
  const savedOn = $derived(!!query.data?.settings.enabled);
</script>

<svelte:head
  ><title
    >{m.settings_head({
      section: m.settings_rail_online_bookings(),
      app: env.PUBLIC_APP_NAME,
    })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_online_bookings()} lead={m.settings_booking_lead()} />

{#if query.data && !query.data.hoursConfigured}
  <div class="mb-6" data-testid="booking-hours-missing">
    <Alert tone="warning" title={m.settings_booking_no_hours_title()} role="alert">
      {m.settings_booking_no_hours_body()}
      {#snippet actions()}
        <Button variant="outline" size="sm" href="{ws.base}/hours">{m.settings_rail_hours()}</Button
        >
      {/snippet}
    </Alert>
  </div>
{/if}

{#if query.isError}
  <SectionError
    what={m.settings_booking_noun()}
    message={toPresentedError(query.error).message}
    onRetry={() => query.refetch()}
    retrying={query.isFetching}
  />
{:else if !form.loaded || !form.draft}
  <FormSkeleton rows={6} toggles />
{:else}
  {@const d = form.draft}
  {@const ro = !form.editable}
  <SettingsBlock
    id="bookings"
    title={m.settings_booking_take()}
    description={m.settings_booking_take_desc()}
  >
    <ConflictAlert {form} />
    <ul class="flex flex-col divide-y border-y">
      <li class="py-4">
        <Field.Root
          orientation="horizontal"
          disabled={ro}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.settings_booking_enabled()}</Field.Label>
            <Field.Description
              >{d.enabled
                ? m.settings_booking_enabled_on()
                : m.settings_booking_enabled_off()}</Field.Description
            >
          </div>
          <Switch
            bind:checked={d.enabled}
            disabled={ro}
            class="mt-0.5"
            data-testid="booking-enabled"
          />
        </Field.Root>
      </li>
    </ul>
    <Field.Root disabled={ro}>
      <Field.Label>{m.settings_booking_mode()}</Field.Label>
      <RadioGroup
        options={modeOptions}
        bind:value={() => d.mode, (v) => (d.mode = v as OnlineBookingMode)}
        disabled={ro}
      />
    </Field.Root>
    {#if ro}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  </SettingsBlock>

  <SettingsBlock
    id="times"
    title={m.settings_booking_times()}
    description={m.settings_booking_times_desc()}
  >
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root disabled={ro}>
        <Field.Label>{m.settings_booking_step()}</Field.Label>
        <Select options={stepOptions} bind:value={d.slotMinutes} disabled={ro} />
      </Field.Root>
      <Field.Root disabled={ro}>
        <Field.Label>{m.settings_booking_duration()}</Field.Label>
        <Select options={durationOptions} bind:value={d.durationMinutes} disabled={ro} />
        <Field.Description>{m.settings_booking_duration_hint()}</Field.Description>
      </Field.Root>
      <Field.Root disabled={ro}>
        <Field.Label>{m.settings_booking_notice()}</Field.Label>
        <Select options={leadOptions} bind:value={d.leadMinutes} disabled={ro} />
        <Field.Description>{m.settings_booking_notice_hint()}</Field.Description>
      </Field.Root>
      <Field.Root disabled={ro}>
        <Field.Label>{m.settings_booking_ahead_label()}</Field.Label>
        <Select options={daysOptions} bind:value={d.maxDaysAhead} disabled={ro} />
      </Field.Root>
      <Field.Root disabled={ro}>
        <Field.Label>{m.settings_booking_last()}</Field.Label>
        <Select options={lastSeatingOptions} bind:value={d.lastSeatingMinutes} disabled={ro} />
        <Field.Description>{m.settings_booking_last_hint()}</Field.Description>
      </Field.Root>
    </div>
    <p class="text-sm text-muted-foreground">
      {m.settings_booking_hours_note()}
      <a href="{ws.base}/hours" class="text-primary underline underline-offset-4"
        >{m.settings_rail_hours()}</a
      >
    </p>
  </SettingsBlock>

  <SettingsBlock
    id="limits"
    title={m.settings_booking_limits()}
    description={m.settings_booking_limits_desc()}
  >
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root invalid={!!fe.minPartySize} disabled={ro}>
        <Field.Label>{m.settings_booking_min_party()}</Field.Label>
        <Input bind:value={d.minPartySize} inputmode="numeric" maxlength={2} disabled={ro} />
        <Field.Error message={fe.minPartySize} />
      </Field.Root>
      <Field.Root invalid={!!fe.maxPartySize} disabled={ro}>
        <Field.Label>{m.settings_booking_max_party()}</Field.Label>
        <Input bind:value={d.maxPartySize} inputmode="numeric" maxlength={2} disabled={ro} />
        <Field.Description>{m.settings_booking_max_party_hint()}</Field.Description>
        <Field.Error message={fe.maxPartySize} />
      </Field.Root>
      <Field.Root invalid={!!fe.maxBookingsPerSlot} disabled={ro}>
        <Field.Label>{m.settings_booking_per_slot()}</Field.Label>
        <Input bind:value={d.maxBookingsPerSlot} inputmode="numeric" maxlength={3} disabled={ro} />
        <Field.Description>{m.settings_booking_per_slot_hint()}</Field.Description>
        <Field.Error message={fe.maxBookingsPerSlot} />
      </Field.Root>
      <Field.Root invalid={!!fe.maxCoversPerSlot} disabled={ro}>
        <Field.Label>{m.settings_booking_covers()}</Field.Label>
        <Input
          bind:value={d.maxCoversPerSlot}
          inputmode="numeric"
          maxlength={4}
          placeholder={m.settings_booking_no_limit()}
          disabled={ro}
        />
        <Field.Description>{m.settings_booking_covers_hint()}</Field.Description>
        <Field.Error message={fe.maxCoversPerSlot} />
      </Field.Root>
      <Field.Root invalid={!!fe.maxPerPhonePerDay} disabled={ro}>
        <Field.Label>{m.settings_booking_per_phone()}</Field.Label>
        <Input bind:value={d.maxPerPhonePerDay} inputmode="numeric" maxlength={2} disabled={ro} />
        <Field.Description>{m.settings_booking_per_phone_hint()}</Field.Description>
        <Field.Error message={fe.maxPerPhonePerDay} />
      </Field.Root>
    </div>
  </SettingsBlock>

  <SettingsBlock
    id="cancel"
    title={m.settings_booking_cancelling()}
    description={m.settings_booking_cancelling_desc()}
  >
    <Field.Root disabled={ro} class="max-w-sm">
      <Field.Label>{m.settings_booking_cutoff()}</Field.Label>
      <Select options={cutoffOptions} bind:value={d.cancelCutoffMinutes} disabled={ro} />
      <Field.Description>{m.settings_booking_cutoff_hint()}</Field.Description>
    </Field.Root>
  </SettingsBlock>

  <SettingsBlock
    id="note"
    title={m.settings_booking_note()}
    description={m.settings_booking_note_desc()}
  >
    <Field.Root disabled={ro}>
      <Field.Label>{m.settings_booking_note_label()}</Field.Label>
      <Textarea
        bind:value={d.note}
        maxlength={L.noteMax}
        rows={3}
        placeholder={m.settings_booking_note_placeholder()}
        disabled={ro}
      />
    </Field.Root>
    {#if d.note.trim()}
      {#each ['hi', 'mr'] as const as locale (locale)}
        <Field.Root disabled={ro}>
          <Field.Label
            ><LanguageName
              text={m.settings_booking_note_in({ language: slot('language') })}
              {locale}
            /></Field.Label
          >
          {#if locale === 'hi'}
            <Textarea
              lang="hi"
              bind:value={d.noteHi}
              maxlength={L.noteMax}
              rows={2}
              placeholder={d.note}
              disabled={ro}
            />
          {:else}
            <Textarea
              lang="mr"
              bind:value={d.noteMr}
              maxlength={L.noteMax}
              rows={2}
              placeholder={d.note}
              disabled={ro}
            />
          {/if}
          <Field.Description>{m.settings_guest_translation_hint()}</Field.Description>
        </Field.Root>
      {/each}
    {/if}
  </SettingsBlock>

  <SettingsBlock
    id="share"
    title={m.settings_booking_share()}
    description={m.settings_booking_share_desc()}
  >
    {#if !savedOn}
      <p class="text-sm text-muted-foreground" data-testid="booking-link-off">
        {m.settings_booking_share_off()}
      </p>
    {/if}
    <code
      class="block w-full rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs break-all text-foreground"
      data-testid="booking-url">{bookingUrl}</code
    >
    <div class="flex flex-wrap items-center gap-2">
      <CopyButton
        value={bookingUrl}
        label={m.settings_booking_copy_link()}
        size="sm"
        variant="outline"
      />
      <Button variant="outline" size="sm" href={bookingUrl} target="_blank" rel="noopener">
        <Icon name="arrow-up-right" size={16} />
        {m.settings_booking_open_page()} <span class="sr-only">{m.settings_new_tab()}</span>
      </Button>
    </div>
    <div class="flex flex-wrap items-end gap-4" bind:this={qrWrap}>
      <QrCode
        value={bookingUrl}
        label={m.settings_booking_qr_label({ name: ws.name })}
        size={152}
      />
      <Button variant="outline" size="sm" onclick={downloadQr} data-testid="booking-qr-download">
        <Icon name="download" size={16} />
        {m.settings_booking_download_qr()}
      </Button>
    </div>
    <p class="text-sm text-muted-foreground">
      {m.settings_booking_where_requests()}
      <a href="{ws.tenant}/tables/reservations" class="text-primary underline underline-offset-4"
        >{m.settings_booking_open_reservations()}</a
      >
    </p>
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
