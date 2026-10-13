<script lang="ts">
  import {
    fromWeekHours,
    saveBusinessSettings,
    settingsKeys,
    timeZoneLabel,
    toPresentedError,
    toWeekHours,
    validateDayHours,
    type SettingsBusiness,
    type WeekHours,
  } from '@ocopus/client-core';
  import { WEEKDAYS, type Weekday } from '@ocopus/domain/browser';
  import { Alert, Button, Field, Icon, Switch, TimeInput } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import { businessQuery, settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { PageForms, SectionForm } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SaveBar from '$lib/settings/SaveBar.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › Opening hours (PRD 16 §5.3, SET-FR-08..10): one window per
   * weekday in the business's own clock. A close at or before the open runs
   * past midnight. Unsaved hours say so instead of showing defaults that
   * look saved (SET-FR-09).
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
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
      label: 'Opening hours',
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
  const zone = $derived(`${ws.timezone} (${timeZoneLabel(ws.timezone)})`);
  const openDays = $derived(
    hours.draft ? WEEKDAYS.filter((d) => !hours.draft!.week[d].closed).length : 0,
  );

  const overnight = (open: string, close: string) => !!open && !!close && close <= open && close !== open;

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
    if (d.closed) return 'Closed';
    return `${d.open} – ${d.close}${overnight(d.open, d.close) ? ' (next day)' : ''}`;
  }
</script>

<svelte:head><title>Opening hours · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Opening hours"
  lead="When {ws.name} is open. Your online store and table ordering follow these hours."
/>

{#if business.isError}
  <SectionError
    what="your opening hours"
    message={toPresentedError(business.error).message}
    onRetry={() => business.refetch()}
    retrying={business.isFetching}
  />
{:else}
  <SettingsBlock
    id="weekly"
    title="Weekly hours"
    description="One window a day. A closing time before the opening time runs past midnight."
  >
    {#if !hours.loaded || !hours.draft}
      <FormSkeleton rows={7} toggles />
    {:else}
      {@const draft = hours.draft}
      <ConflictAlert form={hours} />
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon name="time" size={16} />
          Times are in {zone}.
        </p>
        {#if hours.editable && draft.set}
          <Button variant="ghost" size="sm" class="-mx-3" onclick={copyMonday}>
            <Icon name="copy" size={16} />
            Copy Monday to all
          </Button>
        {/if}
      </div>

      {#if !draft.set}
        <Alert tone="info" title="Hours not set">
          Until you save hours, the store and table ordering don't know when you're open.
          {#snippet actions()}
            {#if hours.editable}
              <Button variant="outline" size="sm" onclick={startTypical}
                >Start from typical hours</Button
              >
            {/if}
          {/snippet}
        </Alert>
      {:else if hours.editable}
        <ul class="flex flex-col divide-y border-y" aria-label="Weekly hours">
          {#each WEEKDAYS as day (day)}
            {@const d = draft.week[day]}
            <li class="flex flex-col gap-3 py-3.5 2xl:flex-row 2xl:items-center 2xl:gap-6">
              <Field.Root
                orientation="horizontal"
                class="w-36 shrink-0 flex-nowrap items-center gap-3"
              >
                <Switch
                  bind:checked={() => !d.closed, (open) => setDay(day, { closed: !open })}
                  aria-label="{day} open"
                />
                <Field.Label class="text-sm font-medium text-foreground">{day}</Field.Label>
              </Field.Root>
              {#if d.closed}
                <p class="text-sm text-muted-foreground 2xl:flex-1">Closed</p>
              {:else}
                <div class="flex flex-1 flex-col gap-1.5">
                  <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Field.Root invalid={!!errors[day]} class="w-32 shrink-0">
                      <Field.Label class="sr-only">{day} opens</Field.Label>
                      <TimeInput
                        bind:value={() => d.open, (v) => setDay(day, { open: v })}
                        aria-describedby={errors[day] ? `hours-${day}-error` : undefined}
                      />
                    </Field.Root>
                    <span class="text-sm text-muted-foreground" aria-hidden="true">to</span>
                    <Field.Root invalid={!!errors[day]} class="w-32 shrink-0">
                      <Field.Label class="sr-only">{day} closes</Field.Label>
                      <TimeInput
                        bind:value={() => d.close, (v) => setDay(day, { close: v })}
                        aria-describedby={errors[day] ? `hours-${day}-error` : undefined}
                      />
                    </Field.Root>
                    {#if overnight(d.open, d.close)}
                      <span class="text-xs text-muted-foreground">next day</span>
                    {/if}
                  </div>
                  {#if errors[day]}
                    <p id="hours-{day}-error" class="text-sm font-medium text-destructive" role="alert">
                      {errors[day]}
                    </p>
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
        <p class="text-sm text-muted-foreground">
          {openDays === 0
            ? 'Closed every day.'
            : openDays === 7
              ? 'Open every day.'
              : `Open ${openDays} days a week.`}
        </p>
      {:else}
        <dl class="flex flex-col divide-y border-y">
          {#each WEEKDAYS as day (day)}
            <div class="flex justify-between gap-6 py-3 text-sm">
              <dt class="font-medium text-foreground">{day}</dt>
              <dd class="text-muted-foreground">{summary(draft.week[day])}</dd>
            </div>
          {/each}
        </dl>
        <ReadOnlyNote text={MANAGERS_PLUS} />
      {/if}
    {/if}
  </SettingsBlock>

  <SaveBar {forms} />
{/if}
