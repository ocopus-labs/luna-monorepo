<script lang="ts">
  import {
    fetchPreferences,
    formatUserDate,
    formatUserTime,
    queryKeys,
    supportedTimeZones,
    timeZoneLabel,
    toPresentedError,
    updateDisplayPreferences,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { USER_DATE_FORMATS, USER_TIME_FORMATS } from '@ocopus/domain';
  import { Button, Combobox, ErrorState, Field, RadioGroup, Skeleton, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { setAccountDateStyle } from './time.svelte';

  /**
   * Time zone and date/time formats (BE-36, PRD 01 AUTH-FR-24). They apply
   * to every date in the account area; inside a business, its own time zone
   * wins (PRD 00 FND-FR-83). Language stays English (India) at launch, so
   * there is no language picker.
   */
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const prefs = createQuery(() => ({
    queryKey: queryKeys.account.preferences(),
    queryFn: () => fetchPreferences(client),
    staleTime: 0,
  }));
  const section = sectionState(
    () => prefs,
    () => ({ isEmpty: () => false }),
  );

  let timezone = $state('');
  let dateFormat = $state<string>('DD/MM/YYYY');
  let timeFormat = $state<string>('12h');
  let seeded = $state<unknown>(null);
  $effect(() => {
    const display = prefs.data?.display;
    if (display && display !== seeded) {
      seeded = display;
      timezone = display.timezone;
      dateFormat = display.dateFormat;
      timeFormat = display.timeFormat;
    }
  });

  const zones = supportedTimeZones().map((z) => ({
    value: z,
    label: `${z.replace(/_/g, ' ')} (${timeZoneLabel(z)})`,
  }));
  const sample = new Date();
  const style = $derived({ timeZone: timezone || 'Asia/Kolkata', dateFormat, timeFormat });
  const dateOptions = $derived(
    USER_DATE_FORMATS.map((f) => ({
      value: f,
      label: formatUserDate(sample, { ...style, dateFormat: f }),
      description: f,
    })),
  );
  const timeOptions = $derived(
    USER_TIME_FORMATS.map((f) => ({
      value: f,
      label: formatUserTime(sample, { ...style, timeFormat: f }),
      description: f === '12h' ? '12-hour clock' : '24-hour clock',
    })),
  );
  const display = $derived(prefs.data?.display ?? null);
  const dirty = $derived(
    !!display &&
      (display.timezone !== timezone ||
        display.dateFormat !== dateFormat ||
        display.timeFormat !== timeFormat),
  );

  let saving = $state(false);
  let failure = $state<string | null>(null);

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!dirty) return;
    saving = true;
    failure = null;
    try {
      const saved = await updateDisplayPreferences(client, {
        timezone,
        dateFormat: dateFormat as (typeof USER_DATE_FORMATS)[number],
        timeFormat: timeFormat as (typeof USER_TIME_FORMATS)[number],
      });
      queryClient.setQueryData(queryKeys.account.preferences(), saved);
      if (saved.display) {
        setAccountDateStyle({
          timeZone: saved.display.timezone,
          dateFormat: saved.display.dateFormat,
          timeFormat: saved.display.timeFormat,
        });
      }
      toast.success('Saved', { description: 'Dates in your account now use these settings.' });
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      saving = false;
    }
  }
</script>

{#if section.current.status === 'loading'}
  <div class="flex flex-col gap-4" aria-busy="true" aria-label="Loading your region settings">
    <Skeleton class="h-4 w-24" /><Skeleton class="h-11 w-full max-w-md" />
    <Skeleton class="h-4 w-24" /><Skeleton class="h-24 w-full max-w-md" />
  </div>
{:else if section.current.status === 'error'}
  <ErrorState
    level={3}
    title="Couldn’t load your region settings"
    message={section.current.error.message}
    onRetry={() => prefs.refetch()}
    retrying={prefs.isFetching}
  />
{:else}
  <form class="flex flex-col gap-6" novalidate onsubmit={save}>
    <FormAlert message={failure} />
    <Field.Root>
      <Field.Label>Time zone</Field.Label>
      <Combobox
        options={zones}
        bind:value={timezone}
        placeholder="Search time zones…"
        limit={60}
        class="max-w-md"
      />
      <Field.Description>Business screens use the business’s own time zone.</Field.Description>
    </Field.Root>
    <div class="grid gap-6 sm:grid-cols-2">
      <Field.Root>
        <Field.Label>Date format</Field.Label>
        <RadioGroup options={dateOptions} bind:value={dateFormat} />
      </Field.Root>
      <Field.Root>
        <Field.Label>Time format</Field.Label>
        <RadioGroup options={timeOptions} bind:value={timeFormat} />
      </Field.Root>
    </div>
    <div class="flex items-center gap-3">
      <Button type="submit" loading={saving}>{saving ? 'Saving…' : 'Save region settings'}</Button>
      {#if dirty && !saving}<span class="text-sm text-muted-foreground">Unsaved changes</span>{/if}
    </div>
  </form>
{/if}
