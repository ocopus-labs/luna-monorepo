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
  import { USER_DATE_FORMATS, USER_TIME_FORMATS } from '@ocopus/domain/browser';
  import { Button, Combobox, ErrorState, Field, Select, Skeleton, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { setAccountDateStyle } from './time.svelte';

  /**
   * Time zone and date/time formats (BE-36, PRD 01 AUTH-FR-24). They apply
   * to every date in the account area; inside a business, its own time zone
   * wins (PRD 00 FND-FR-83). The language has its own section
   * (`AccountLanguage`), which saves and applies at once.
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

  // The form follows the saved values; edits override them until the next save.
  const display = $derived(prefs.data?.display ?? null);
  let timezone = $derived(display?.timezone ?? '');
  let dateFormat = $derived<string>(display?.dateFormat ?? 'DD/MM/YYYY');
  let timeFormat = $derived<string>(display?.timeFormat ?? '12h');

  const zones = supportedTimeZones().map((z) => ({
    value: z,
    label: `${z.replace(/_/g, ' ')} (${timeZoneLabel(z)})`,
  }));
  const sample = new Date();
  const style = $derived({ timeZone: timezone || 'Asia/Kolkata', dateFormat, timeFormat });
  const dateOptions = $derived(
    USER_DATE_FORMATS.map((f) => ({
      value: f,
      label: `${formatUserDate(sample, { ...style, dateFormat: f })}  (${f})`,
    })),
  );
  const timeOptions = $derived(
    USER_TIME_FORMATS.map((f) => ({
      value: f,
      label: `${formatUserTime(sample, { ...style, timeFormat: f })}  (${f === '12h' ? m.account_region_12h() : m.account_region_24h()})`,
    })),
  );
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
      toast.success(m.common_save(), { description: m.account_region_saved_body() });
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      saving = false;
    }
  }
</script>

{#if section.current.status === 'loading'}
  <div class="flex flex-col gap-4" aria-busy="true" aria-label={m.account_region_loading()}>
    <Skeleton class="h-4 w-24" /><Skeleton class="h-11 w-full max-w-md" />
    <Skeleton class="h-4 w-24" /><Skeleton class="h-24 w-full max-w-md" />
  </div>
{:else if section.current.status === 'error'}
  <ErrorState
    level={3}
    title={m.account_region_load_failed()}
    message={section.current.error.message}
    onRetry={() => prefs.refetch()}
    retrying={prefs.isFetching}
  />
{:else}
  <form class="flex flex-col gap-6" novalidate onsubmit={save}>
    <FormAlert message={failure} />
    <Field.Root>
      <Field.Label>{m.account_region_time_zone()}</Field.Label>
      <Combobox
        options={zones}
        bind:value={() => timezone, (v) => (timezone = v)}
        placeholder={m.account_region_search_zones()}
        limit={60}
        class="max-w-md"
      />
      <Field.Description>{m.account_region_zone_hint()}</Field.Description>
    </Field.Root>
    <div class="grid max-w-xl gap-5 sm:grid-cols-[minmax(16rem,1fr)_minmax(10rem,1fr)]">
      <Field.Root>
        <Field.Label>{m.account_region_date_format()}</Field.Label>
        <Select options={dateOptions} bind:value={() => dateFormat, (v) => (dateFormat = v)} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.account_region_time_format()}</Field.Label>
        <Select options={timeOptions} bind:value={() => timeFormat, (v) => (timeFormat = v)} />
      </Field.Root>
    </div>
    <div class="flex items-center gap-3">
      <Button type="submit" loading={saving}
        >{saving ? m.common_saving() : m.account_region_save()}</Button
      >
      {#if dirty && !saving}<span class="text-sm text-muted-foreground"
          >{m.account_unsaved_changes()}</span
        >{/if}
    </div>
  </form>
{/if}
