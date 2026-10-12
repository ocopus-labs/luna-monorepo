<script lang="ts">
  import {
    dailySummaryKeys,
    fetchDailySummaryPreview,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { untrack } from 'svelte';
  import {
    Button,
    Dialog,
    ErrorState,
    Icon,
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
    const wd = d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
    const dm = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    return `${wd} ${dm}`;
  };
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-[34rem]" data-testid="summary-preview">
    <Dialog.Header>
      <Dialog.Title>Preview</Dialog.Title>
      <Dialog.Description>
        The summary for a business day, as it would arrive at {clockLabel(sendAt)} the next morning.
      </Dialog.Description>
    </Dialog.Header>

    <div class="flex flex-wrap items-center justify-between gap-3">
      <SegmentedControl
        options={[
          { value: 'whatsapp', label: 'WhatsApp', icon: 'messages', disabled: !whatsappOnPlan },
          { value: 'email', label: 'Email', icon: 'mail' },
        ]}
        value={tab}
        onValueChange={(v) => (tab = v as 'whatsapp' | 'email')}
      />
      <div class="flex items-center gap-1" role="group" aria-label="Business day">
        <IconButton
          icon="chevron-left"
          label="Day before"
          variant="ghost"
          disabled={shown <= oldest}
          onclick={() => (day = shift(shown, -1))}
        />
        <span class="min-w-32 text-center text-sm font-medium tabular-nums" aria-live="polite">
          {shown === yesterday ? 'Yesterday' : dayLabel(shown)}
          {#if shown === yesterday}<span class="font-normal text-muted-foreground">
              · {dayLabel(shown)}</span
            >{/if}
        </span>
        <IconButton
          icon="chevron-right"
          label="Day after"
          variant="ghost"
          disabled={shown >= yesterday}
          onclick={() => (day = shift(shown, 1))}
        />
      </div>
    </div>

    {#if preview.isError}
      <ErrorState
        level={3}
        title="Couldn’t build the preview"
        message={toPresentedError(preview.error).message}
        onRetry={() => preview.refetch()}
        retrying={preview.isFetching}
        class="items-start text-left"
      />
    {:else if !preview.data}
      <div class="flex flex-col gap-3 rounded-2xl bg-muted p-4" aria-busy="true">
        <span class="sr-only">Loading the preview…</span>
        <Skeleton class="h-4 w-48" />
        {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}<Skeleton class="h-4 w-full max-w-80" />{/each}
      </div>
    {:else if preview.data.kind === 'closed'}
      <div class="flex items-start gap-3 rounded-xl border px-4 py-3 text-sm" data-preview-closed>
        <Icon name="time" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
        <p>
          Nothing is sent for {preview.data.dayLabel}: your opening hours mark that day as closed.
        </p>
      </div>
    {:else if tab === 'whatsapp'}
      <MessageBubble
        text={preview.data.whatsappText}
        button={preview.data.buttonLabel}
        time={clockLabel(sendAt)}
        sender="Daily summary · {ws.name}"
      />
      <p class="text-xs text-muted-foreground">
        Lines you switched off, or with nothing to say, show as a dash: WhatsApp sends the same
        template every day.
      </p>
    {:else}
      <div class="flex flex-col gap-2">
        <p class="text-sm">
          <span class="text-muted-foreground">Subject</span>
          <span class="font-medium">{preview.data.emailSubject}</span>
        </p>
        <iframe
          title="Email preview"
          srcdoc={preview.data.emailHtml}
          sandbox=""
          class="h-[28rem] w-full rounded-xl border bg-card"
        ></iframe>
      </div>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>Close</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
