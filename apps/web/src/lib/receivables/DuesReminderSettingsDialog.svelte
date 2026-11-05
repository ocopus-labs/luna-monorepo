<script lang="ts">
  import {
    duesReminderKeys,
    fetchDuesReminderSettings,
    receivableKeys,
    toPresentedError,
    updateDuesReminderSettings,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    DUES_REMINDER_CHANNELS,
    DUES_REMINDER_GAP_DAYS,
    DUES_REMINDER_LIMITS,
    type DuesReminderChannel,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    Field,
    Input,
    Skeleton,
    Switch,
    TimeInput,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { channelLabel } from './dues-format';

  /**
   * RX-69: the dues reminder schedule (off by default). When on, a customer
   * whose oldest unpaid bill is the chosen number of days past due gets
   * their statement link, at most once a week (a reminder by hand counts),
   * never in the quiet hours (business time). The channels also apply to
   * reminders sent by hand. SMS and WhatsApp stay unavailable until their
   * templates are approved for this deployment (DLT / Meta). Read-only for
   * the accountant (`canEdit` false).
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    canEdit: boolean;
  }
  let { open = $bindable(false), client, businessId, canEdit }: Props = $props();
  const queryClient = useQueryClient();

  const q = createQuery(() => ({
    queryKey: duesReminderKeys.settings({ businessId }),
    queryFn: () => fetchDuesReminderSettings(client, { businessId }),
    enabled: open,
  }));

  let enabled = $state(false);
  let overdueDays = $state('7');
  let quietStart = $state('21:00');
  let quietEnd = $state('09:00');
  let linkDays = $state('14');
  let channels = $state<DuesReminderChannel[]>(['email']);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);
  let loadedVersion = $state<number | null>(null);

  $effect(() => {
    const d = q.data;
    if (!open || !d || loadedVersion === d.version) return;
    loadedVersion = d.version;
    enabled = d.settings.enabled;
    overdueDays = String(d.settings.overdueDays);
    quietStart = d.settings.quietStart;
    quietEnd = d.settings.quietEnd;
    linkDays = String(d.settings.linkDays);
    channels = [...d.settings.channels];
    error = null;
    touched = false;
  });
  $effect(() => {
    if (!open) loadedVersion = null;
  });

  const available = (c: DuesReminderChannel) =>
    q.data?.channels.find((s) => s.channel === c)?.available ?? c === 'email';

  const int = (s: string, lo: number, hi: number) => {
    const n = Number(s.trim());
    return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
  };
  const errors = $derived.by(() => {
    if (!touched) return {} as Record<string, string>;
    const e: Record<string, string> = {};
    const od = DUES_REMINDER_LIMITS.overdueDays;
    const ld = DUES_REMINDER_LIMITS.linkDays;
    if (int(overdueDays, od.min, od.max) === null)
      e.overdueDays = m.finance_dues_err_days({ min: od.min, max: od.max });
    if (int(linkDays, ld.min, ld.max) === null)
      e.linkDays = m.finance_dues_err_days({ min: ld.min, max: ld.max });
    if (!/^\d{2}:\d{2}$/.test(quietStart) || !/^\d{2}:\d{2}$/.test(quietEnd))
      e.quiet = m.finance_dues_err_time();
    if (!channels.length) e.channels = m.finance_dues_err_channel();
    return e;
  });

  function toggle(c: DuesReminderChannel, on: boolean) {
    channels = on ? [...new Set([...channels, c])] : channels.filter((v) => v !== c);
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy || !canEdit || Object.keys(errors).length) return;
    busy = true;
    error = null;
    try {
      await updateDuesReminderSettings(
        client,
        { businessId },
        {
          enabled,
          overdueDays: Number(overdueDays),
          quietStart,
          quietEnd,
          channels,
          linkDays: Number(linkDays),
          expectedVersion: q.data?.version ?? 0,
        },
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: duesReminderKeys.settings({ businessId }) }),
        queryClient.invalidateQueries({ queryKey: receivableKeys.all(businessId) }),
      ]);
      toast.success(
        enabled ? m.finance_dues_settings_saved_on() : m.finance_dues_settings_saved_off(),
      );
      open = false;
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg" data-dues-settings>
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>{m.finance_dues_settings_title()}</Dialog.Title>
        <Dialog.Description
          >{m.finance_dues_settings_desc({ days: DUES_REMINDER_GAP_DAYS })}</Dialog.Description
        >
      </Dialog.Header>

      {#if q.isPending}
        <div class="flex flex-col gap-4" aria-hidden="true">
          <Skeleton class="h-11 w-full" />
          <Skeleton class="h-11 w-full" />
          <Skeleton class="h-11 w-2/3" />
        </div>
      {:else if q.isError}
        <Alert tone="destructive" title={m.finance_dues_settings_error()}>
          {#snippet actions()}<Button variant="outline" size="sm" onclick={() => q.refetch()}
              >{m.common_retry()}</Button
            >{/snippet}
        </Alert>
      {:else}
        <fieldset class="flex flex-col gap-5" disabled={!canEdit}>
          <Field.Root
            orientation="horizontal"
            class="flex-nowrap items-start justify-between gap-4"
          >
            <div class="flex min-w-0 flex-col gap-0.5">
              <Field.Label class="font-medium">{m.finance_dues_settings_enabled()}</Field.Label>
              <Field.Description>{m.finance_dues_settings_enabled_help()}</Field.Description>
            </div>
            <Switch bind:checked={enabled} disabled={!canEdit} />
          </Field.Root>

          <div class="grid grid-cols-2 gap-4 border-t pt-4">
            <Field.Root invalid={!!errors.overdueDays}>
              <Field.Label>{m.finance_dues_settings_after()}</Field.Label>
              <Input bind:value={overdueDays} inputmode="numeric" class="tabular-nums" />
              <Field.Description>{m.finance_dues_settings_after_help()}</Field.Description>
              {#if errors.overdueDays}<Field.Error>{errors.overdueDays}</Field.Error>{/if}
            </Field.Root>
            <Field.Root invalid={!!errors.linkDays}>
              <Field.Label>{m.finance_dues_settings_link_days()}</Field.Label>
              <Input bind:value={linkDays} inputmode="numeric" class="tabular-nums" />
              <Field.Description>{m.finance_dues_settings_link_days_help()}</Field.Description>
              {#if errors.linkDays}<Field.Error>{errors.linkDays}</Field.Error>{/if}
            </Field.Root>
          </div>

          <div class="flex flex-col gap-2 border-t pt-4">
            <div class="grid grid-cols-2 gap-4">
              <Field.Root invalid={!!errors.quiet}>
                <Field.Label>{m.finance_dues_settings_quiet_from()}</Field.Label>
                <TimeInput bind:value={quietStart} />
              </Field.Root>
              <Field.Root invalid={!!errors.quiet}>
                <Field.Label>{m.finance_dues_settings_quiet_to()}</Field.Label>
                <TimeInput bind:value={quietEnd} />
              </Field.Root>
            </div>
            <p class="text-sm text-muted-foreground">{m.finance_dues_settings_quiet_help()}</p>
            {#if errors.quiet}<p class="text-sm text-destructive">{errors.quiet}</p>{/if}
          </div>

          <div class="flex flex-col gap-1 border-t pt-4">
            <p class="text-sm font-medium text-foreground">{m.finance_dues_settings_channels()}</p>
            <p class="text-sm text-muted-foreground">{m.finance_dues_settings_channels_help()}</p>
            <ul class="divide-y">
              {#each DUES_REMINDER_CHANNELS as c (c)}
                {@const ok = available(c)}
                <li>
                  <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3 py-1">
                    <Checkbox
                      checked={channels.includes(c)}
                      disabled={!canEdit || (!ok && !channels.includes(c))}
                      onCheckedChange={(v) => toggle(c, v === true)}
                    />
                    <div class="flex min-w-0 flex-1 flex-col">
                      <Field.Label class="font-normal">{channelLabel(c)}</Field.Label>
                      {#if !ok}
                        <Field.Description
                          >{m.finance_dues_settings_channel_waiting()}</Field.Description
                        >
                      {/if}
                    </div>
                  </Field.Root>
                </li>
              {/each}
            </ul>
            {#if errors.channels}<p class="text-sm text-destructive">{errors.channels}</p>{/if}
          </div>
        </fieldset>
        {#if !canEdit}
          <p class="text-sm text-muted-foreground">{m.finance_dues_settings_read_only()}</p>
        {/if}
      {/if}

      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}
          >{canEdit ? m.common_cancel() : m.common_close()}</Button
        >
        {#if canEdit}
          <Button type="submit" loading={busy} disabled={q.isPending || q.isError}
            >{m.common_save()}</Button
          >
        {/if}
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
