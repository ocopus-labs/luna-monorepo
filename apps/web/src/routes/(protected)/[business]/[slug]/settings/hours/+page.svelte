<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    fromWeekHours,
    saveBusinessSettings,
    settingsKeys,
    timeZoneLabel,
    toPresentedError,
    toWeekHours,
    uiDateLocale,
    validateDayHours,
    type SettingsBusiness,
    type WeekHours,
  } from '@ocopus/client-core';
  import { WEEKDAYS, type Weekday } from '@ocopus/domain/browser';
  import {
    Button,
    ErrorState,
    Field,
    FormSkeleton,
    Icon,
    PageEmpty,
    PageHeader,
    SettingRow,
    SettingsGroup,
    Switch,
    TimeInput,
  } from '@ocopus/ui';
  import { businessVertical } from '$lib/i18n/vertical';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SettingsSave from '$lib/settings/SettingsSave.svelte';

  /**
   * Settings › Opening hours (PRD 16 §5.3, SET-FR-08..10): one window per
   * weekday in the business's own clock. A close at or before the open runs
   * past midnight. Unsaved hours say so instead of showing defaults that
   * look saved (SET-FR-09).
   *
   * UI-4f: a day is a `SettingRow` (its switch, and its times only while it
   * is open); hours never saved are a first-run `PageEmpty` with "Start
   * from typical hours"; one shared `FormFooter` (`SettingsSave`).
   */
  const ws = settingsWorkspace();
  const env = publicEnv();

  /** A weekday in the UI language ("Monday", "सोमवार"); 1–7 Jan 2024 run Monday to Sunday. */
  const DAY_INDEX: Record<Weekday, number> = {
    Monday: 1,
    Tuesday: 2,
    Wednesday: 3,
    Thursday: 4,
    Friday: 5,
    Saturday: 6,
    Sunday: 7,
  };
  const dayName = (day: Weekday) =>
    new Intl.DateTimeFormat(uiDateLocale(), { weekday: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, 0, DAY_INDEX[day])),
    );
  const business = businessQuery(ws);

  interface Hours {
    /** False until hours have been saved (or started from typical hours). */
    set: boolean;
    week: WeekHours;
  }

  function closedWeek(): WeekHours {
    const week = toWeekHours(null);
    for (const d of WEEKDAYS) week[d] = { ...week[d], closed: true };
    return week;
  }

  const toHours = (b: SettingsBusiness): Hours =>
    b.businessHours && Object.keys(b.businessHours).length > 0
      ? { set: true, week: toWeekHours(b.businessHours) }
      : { set: false, week: closedWeek() };

  const forms = new PageForms();
  const hours = forms.add(
    new SectionForm<Hours>({
      label: m.settings_rail_hours,
      seed: () => (business.data ? toHours(business.data) : null),
      editable: () => ws.access.sections.hours.write,
      validate: (d) => {
        const e: Record<string, string> = {};
        for (const day of WEEKDAYS) {
          const problem = validateDayHours(d.week[day]);
          if (problem) e[day] = problem;
        }
        return e;
      },
      save: async (d) => {
        const saved = await saveBusinessSettings(ws.client, ws.businessId, {
          businessHours: fromWeekHours(d.week),
          expectedVersions: { hours: business.data?.versions.hours ?? 0 },
        });
        ws.queryClient.setQueryData(settingsKeys.business(ws.businessId), saved);
        return toHours(saved);
      },
      refetch: () => business.refetch(),
    }),
  );

  const errors = $derived(hours.visibleErrors);
  const vertical = $derived(businessVertical());
  const zone = $derived(`${ws.timezone} (${timeZoneLabel(ws.timezone)})`);
  const openDays = $derived(
    hours.draft ? WEEKDAYS.filter((d) => !hours.draft!.week[d].closed).length : 0,
  );

  const overnight = (open: string, close: string) =>
    !!open && !!close && close <= open && close !== open;

  function startTypical() {
    if (!hours.draft) return;
    const week = toWeekHours(null);
    hours.draft = { set: true, week };
  }

  function copyMonday() {
    if (!hours.draft) return;
    const mon = hours.draft.week.Monday;
    const week = { ...hours.draft.week };
    for (const d of WEEKDAYS) week[d] = { ...mon };
    hours.draft = { ...hours.draft, week };
  }

  function setDay(day: Weekday, patch: Partial<WeekHours[Weekday]>) {
    if (!hours.draft) return;
    hours.draft = {
      set: true,
      week: { ...hours.draft.week, [day]: { ...hours.draft.week[day], ...patch } },
    };
  }

  function summary(d: WeekHours[Weekday]): string {
    if (d.closed) return m.settings_hours_closed();
    return overnight(d.open, d.close)
      ? m.settings_hours_range_next({ open: d.open, close: d.close })
      : `${d.open} – ${d.close}`;
  }
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_hours(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_rail_hours()}
    description={vertical === 'restaurant'
      ? m.settings_hours_lead({ name: ws.name })
      : m.settings_u4_hours_lead({ name: ws.name })}
  />

  {#if business.isError && !business.data}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_hours_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(business.error).message })}
      onRetry={() => business.refetch()}
      retrying={business.isFetching}
    />
  {:else if !hours.loaded || !hours.draft}
    <FormSkeleton rows={7} toggles />
  {:else if !hours.draft.set}
    <PageEmpty
      kind="first-run"
      title={m.settings_hours_not_set()}
      description={vertical === 'restaurant'
        ? m.settings_hours_not_set_body()
        : m.settings_u4_hours_not_set_body()}
      action={hours.editable ? { label: m.settings_hours_typical(), onclick: startTypical } : null}
    />
    {#if !hours.editable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}
  {:else}
    {@const draft = hours.draft}
    <SettingsGroup
      id="weekly"
      title={m.settings_hours_weekly()}
      description={m.settings_hours_weekly_desc()}
    >
      <ConflictAlert form={hours} />
      {#each WEEKDAYS as day (day)}
        {@const d = draft.week[day]}
        <SettingRow
          label={dayName(day)}
          description={!hours.editable || (!d.closed && overnight(d.open, d.close))
            ? summary(d)
            : undefined}
          error={hours.editable ? errors[day] : null}
        >
          {#snippet control()}
            {#if hours.editable}
              <div class="flex flex-wrap items-center justify-end gap-x-2 gap-y-2">
                {#if !d.closed}
                  <Field.Root invalid={!!errors[day]} class="w-32 shrink-0">
                    <Field.Label class="sr-only"
                      >{m.settings_hours_day_opens({ day: dayName(day) })}</Field.Label
                    >
                    <TimeInput bind:value={() => d.open, (v) => setDay(day, { open: v })} />
                  </Field.Root>
                  <span class="text-sm text-muted-foreground" aria-hidden="true"
                    >{m.settings_hours_to()}</span
                  >
                  <Field.Root invalid={!!errors[day]} class="w-32 shrink-0">
                    <Field.Label class="sr-only"
                      >{m.settings_hours_day_closes({ day: dayName(day) })}</Field.Label
                    >
                    <TimeInput bind:value={() => d.close, (v) => setDay(day, { close: v })} />
                  </Field.Root>
                {:else}
                  <span class="text-sm text-muted-foreground">{m.settings_hours_closed()}</span>
                {/if}
                <Switch
                  class="ml-2"
                  bind:checked={() => !d.closed, (open) => setDay(day, { closed: !open })}
                  aria-label={m.settings_hours_day_open({ day: dayName(day) })}
                />
              </div>
            {/if}
          {/snippet}
        </SettingRow>
      {/each}
      {#snippet footnote()}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <span class="flex items-center gap-2">
            <Icon name="time" size={16} />
            {m.settings_hours_zone({ zone })}
            {openDays === 0
              ? m.settings_hours_closed_all()
              : openDays === 7
                ? m.settings_hours_open_all()
                : m.settings_hours_open_days({ count: openDays })}
          </span>
          {#if hours.editable}
            <Button variant="ghost" onclick={copyMonday}>
              <Icon name="copy" size={16} />
              {m.settings_hours_copy({ day: dayName('Monday') })}
            </Button>
          {:else}
            <ReadOnlyNote text={MANAGERS_PLUS} />
          {/if}
        </div>
      {/snippet}
    </SettingsGroup>

    <SettingsSave {forms} />
  {/if}
</div>
