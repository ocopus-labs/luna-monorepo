<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    fetchPushBusinessPrefs,
    pushKeys,
    timeZoneLabel,
    toPresentedError,
    updatePushBusinessPrefs,
    type BusinessSummary,
    type PushBusinessPrefs,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { USER_ROLES } from '@ocopus/domain/browser';
  import { ErrorState, Field, Skeleton, Switch, TimeInput, toast } from '@ocopus/ui';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * One business's alerts on this device (pwa-brief §6.8, PUSH-08): the
   * business switch, then one switch per event this member can receive
   * there (the server lists only those, so STAFF never see money-adjacent
   * events like the daily summary), and quiet hours in the business's
   * timezone. Every change saves at once, optimistically, and rolls back
   * with a toast if the server refuses it.
   */
  interface Props {
    business: BusinessSummary;
    subscriptionId: string;
    /** The device row changed (a business turned on or off). */
    onChanged?: () => void;
  }
  let { business, subscriptionId, onChanged }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const key = $derived(pushKeys.prefs(business.id, subscriptionId));
  const prefs = createQuery(() => ({
    queryKey: key,
    queryFn: () => fetchPushBusinessPrefs(client, business.id, subscriptionId),
    staleTime: 0,
  }));

  const DEFAULT_QUIET = { start: '22:00', end: '07:00' };
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  const isStaff = $derived(business.role === USER_ROLES.STAFF);

  let saving = $state(false);

  async function save(next: PushBusinessPrefs, message?: string) {
    const previous = prefs.data;
    if (!previous) return;
    queryClient.setQueryData(key, next);
    saving = true;
    try {
      const saved = await updatePushBusinessPrefs(client, business.id, subscriptionId, {
        enabled: next.enabled,
        events: Object.fromEntries(next.events.map((e) => [e.key, e.enabled])),
        quietStart: next.quietStart,
        quietEnd: next.quietEnd,
      });
      queryClient.setQueryData(key, saved);
      if (previous.enabled !== saved.enabled) onChanged?.();
      if (message) toast.success(message);
    } catch (error) {
      queryClient.setQueryData(key, previous);
      toast.error(m.pwa_push_save_failed(), {
        description: toPresentedError(error).message,
      });
    } finally {
      saving = false;
    }
  }

  function setEnabled(value: boolean) {
    if (!prefs.data) return;
    void save(
      { ...prefs.data, enabled: value },
      value ? undefined : m.pwa_push_off_toast({ name: business.name }),
    );
  }

  function setEvent(eventKey: string, value: boolean) {
    if (!prefs.data) return;
    void save({
      ...prefs.data,
      events: prefs.data.events.map((e) => (e.key === eventKey ? { ...e, enabled: value } : e)),
    });
  }

  function setQuiet(on: boolean) {
    if (!prefs.data) return;
    void save({
      ...prefs.data,
      quietStart: on ? DEFAULT_QUIET.start : null,
      quietEnd: on ? DEFAULT_QUIET.end : null,
    });
  }

  function setQuietTime(which: 'quietStart' | 'quietEnd', value: string) {
    if (!prefs.data || !HHMM.test(value) || prefs.data[which] === value) return;
    void save({ ...prefs.data, [which]: value });
  }

  const quietOn = $derived(!!prefs.data?.quietStart && !!prefs.data?.quietEnd);
  const zone = $derived(prefs.data ? timeZoneLabel(prefs.data.timezone) : '');
</script>

<div class="flex flex-col" data-push-business={business.id}>
  <div class="flex items-center gap-3 py-4">
    <BusinessMark name={business.name} logo={business.logo} palette={business.palette} size="sm" />
    <Field.Root
      orientation="horizontal"
      disabled={!prefs.data || saving}
      class="min-w-0 flex-1 flex-nowrap items-center justify-between gap-6"
    >
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label class="truncate text-sm font-medium text-foreground"
          ><span class="sr-only">{m.pwa_push_alerts_from({ name: business.name })}</span><span
            aria-hidden="true">{business.name}</span
          ></Field.Label
        >
        <Field.Description>
          {#if prefs.data?.enabled}{m.pwa_push_on_device()}{:else}{m.pwa_push_off_device()}{/if}
        </Field.Description>
      </div>
      {#if prefs.data}
        <Switch bind:checked={() => prefs.data!.enabled, setEnabled} />
      {:else if !prefs.isError}
        <Skeleton class="h-6 w-10 rounded-full" />
      {/if}
    </Field.Root>
  </div>

  {#if prefs.isError}
    <div class="pb-4">
      <ErrorState
        level={3}
        title={m.pwa_push_load_failed({ name: business.name })}
        message={toPresentedError(prefs.error).message}
        onRetry={() => prefs.refetch()}
        retrying={prefs.isFetching}
      />
    </div>
  {:else if prefs.data?.enabled}
    <ul class="flex flex-col divide-y border-t pl-0 sm:pl-11" aria-label={m.pwa_push_alerts_from({ name: business.name })}>
      {#each prefs.data.events as event (event.key)}
        <li class="py-3.5" data-push-event={event.key}>
          <Field.Root
            orientation="horizontal"
            disabled={saving}
            class="flex-nowrap items-start justify-between gap-6"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label class="text-sm font-medium text-foreground">{event.label}</Field.Label>
              <Field.Description>{event.description}</Field.Description>
            </div>
            <Switch
              bind:checked={() => event.enabled, (v) => setEvent(event.key, v)}
              class="mt-0.5"
            />
          </Field.Root>
        </li>
      {/each}
      <li class="flex flex-col gap-4 py-3.5" data-push-quiet>
        <Field.Root
          orientation="horizontal"
          disabled={saving}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label class="text-sm font-medium text-foreground">{m.pwa_push_quiet_hours()}</Field.Label>
            <Field.Description>
              {#if quietOn}
                {m.pwa_push_quiet_on({
                  start: prefs.data.quietStart ?? '',
                  end: prefs.data.quietEnd ?? '',
                })}
              {:else}
                {m.pwa_push_quiet_off()}
              {/if}
            </Field.Description>
          </div>
          <Switch bind:checked={() => quietOn, setQuiet} class="mt-0.5" />
        </Field.Root>
        {#if quietOn}
          <div class="grid max-w-sm grid-cols-2 gap-4">
            <Field.Root>
              <Field.Label>{m.pwa_push_from()}</Field.Label>
              <TimeInput
                value={prefs.data.quietStart ?? ''}
                onchange={(e) => setQuietTime('quietStart', e.currentTarget.value)}
              />
              <Field.Description class="sr-only">{m.pwa_push_times_in({ zone })}</Field.Description>
            </Field.Root>
            <Field.Root>
              <Field.Label>{m.pwa_push_to()}</Field.Label>
              <TimeInput
                value={prefs.data.quietEnd ?? ''}
                onchange={(e) => setQuietTime('quietEnd', e.currentTarget.value)}
              />
              <Field.Description class="sr-only">{m.pwa_push_times_in({ zone })}</Field.Description>
            </Field.Root>
          </div>
          <p class="-mt-2 text-sm text-pretty text-muted-foreground">
            {m.pwa_push_times_in_business({ name: business.name, zone })}
          </p>
        {/if}
      </li>
    </ul>
    {#if isStaff}
      <p class="border-t py-3 text-sm text-pretty text-muted-foreground sm:pl-11">
        {m.pwa_push_staff_note({ name: business.name })}
      </p>
    {/if}
  {/if}
</div>
