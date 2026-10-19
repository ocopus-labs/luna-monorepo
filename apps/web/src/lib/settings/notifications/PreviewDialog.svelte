<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    dailySummaryKeys,
    fetchDailySummaryPreview,
    toPresentedError,
    uiDateLocale,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { untrack } from 'svelte';
  import {
    Alert,
    Button,
    Dialog,
    ErrorState,
    IconButton,
    SegmentedControl,
    Skeleton,
  } from '@ocopus/ui';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import MessageBubble from './MessageBubble.svelte';
  import { clockLabel } from './present';

  /**
   * "Preview" (§1.8): the summary for a closed business day exactly as the
   * server would send it, on WhatsApp (a plain phone-like block) or by
   * email (the real email in a sandboxed frame). Yesterday by default; the
   * stepper walks back up to 92 days.
   */
  interface Props {
    open: boolean;
    ws: SettingsWorkspace;
    /** `YYYY-MM-DD` today on the business clock. */
    today: string;
    sendAt: string;
    /** Which tab opens first. */
    channel: 'whatsapp' | 'email';
    whatsappOnPlan: boolean;
  }

  let { open = $bindable(false), ws, today, sendAt, channel, whatsappOnPlan }: Props = $props();

  const shift = (key: string, days: number) =>
    new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const yesterday = $derived(shift(today, -1));
  let day = $state<string | null>(null);
  const shown = $derived(day ?? yesterday);
  const oldest = $derived(shift(today, -92));
  // svelte-ignore state_referenced_locally
  let tab = $state<'whatsapp' | 'email'>(channel);

  $effect(() => {
    if (!open) return;
    untrack(() => {
      day = null;
      tab = channel;
    });
  });

  const preview = createQuery(() => ({
    queryKey: dailySummaryKeys.preview(ws.businessId, shown),
    queryFn: () => fetchDailySummaryPreview(ws.client, ws.businessId, shown),
    enabled: open,
    staleTime: 60_000,
  }));

  const dayLabel = (key: string) => {
    const d = new Date(`${key}T00:00:00Z`);
    const locale = uiDateLocale();
    const wd = d.toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' });
    const dm = d.toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
    return `${wd} ${dm}`;
  };
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-[34rem]" data-testid="summary-preview">
    <Dialog.Header>
      <Dialog.Title>{m.settings_notif_preview()}</Dialog.Title>
      <Dialog.Description>
        {m.settings_notif_preview_desc({ time: clockLabel(sendAt) })}
      </Dialog.Description>
    </Dialog.Header>

    <div class="flex flex-wrap items-center justify-between gap-3">
      <SegmentedControl
        options={[
          { value: 'whatsapp', label: 'WhatsApp', icon: 'messages', disabled: !whatsappOnPlan },
          { value: 'email', label: m.settings_general_email(), icon: 'mail' },
        ]}
        value={tab}
        onValueChange={(v) => (tab = v as 'whatsapp' | 'email')}
      />
      <div
        class="flex items-center gap-1"
        role="group"
        aria-label={m.settings_notif_business_day()}
      >
        <IconButton
          icon="chevron-left"
          label={m.settings_notif_day_before()}
          variant="ghost"
          disabled={shown <= oldest}
          onclick={() => (day = shift(shown, -1))}
        />
        <span class="min-w-32 text-center text-sm font-medium tabular-nums" aria-live="polite">
          {shown === yesterday ? m.settings_notif_yesterday() : dayLabel(shown)}
          {#if shown === yesterday}<span class="font-normal text-muted-foreground">
              · {dayLabel(shown)}</span
            >{/if}
        </span>
        <IconButton
          icon="chevron-right"
          label={m.settings_notif_day_after()}
          variant="ghost"
          disabled={shown >= yesterday}
          onclick={() => (day = shift(shown, 1))}
        />
      </div>
    </div>

    {#if preview.isError}
      <ErrorState
        level={3}
        title={m.settings_notif_preview_error()}
        message={toPresentedError(preview.error).message}
        onRetry={() => preview.refetch()}
        retrying={preview.isFetching}
        class="items-start text-left"
      />
    {:else if !preview.data}
      <div class="flex flex-col gap-3 rounded-2xl bg-muted p-4" aria-busy="true">
        <span class="sr-only">{m.settings_notif_preview_loading()}</span>
        <Skeleton class="h-4 w-48" />
        {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}<Skeleton class="h-4 w-full max-w-80" />{/each}
      </div>
    {:else if preview.data.kind === 'closed'}
      <Alert tone="info">
        {m.settings_notif_closed_day({ day: preview.data.dayLabel })}
      </Alert>
    {:else if tab === 'whatsapp'}
      <MessageBubble
        text={preview.data.whatsappText}
        button={preview.data.buttonLabel}
        time={clockLabel(sendAt)}
        sender={m.settings_notif_sender({ name: ws.name })}
      />
      <p class="text-xs text-muted-foreground">
        {m.settings_notif_dash_hint()}
      </p>
    {:else}
      <div class="flex flex-col gap-2">
        <p class="text-sm">
          <span class="text-muted-foreground">{m.settings_notif_subject()}</span>
          <span class="font-medium">{preview.data.emailSubject}</span>
        </p>
        <iframe
          title={m.settings_notif_email_preview()}
          srcdoc={preview.data.emailHtml}
          sandbox=""
          class="h-[28rem] w-full rounded-xl border bg-card"
        ></iframe>
      </div>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_close()}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
