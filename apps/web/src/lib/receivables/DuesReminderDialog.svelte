<script lang="ts">
  import {
    formatMoney,
    previewDuesReminders,
    receivableKeys,
    sendDuesReminders,
    toPresentedError,
    type DuesReminderRecipient,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Badge, Button, Dialog, Icon, Skeleton, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { formatDateTime } from '@ocopus/client-core';
  import { channelLabel, skipLabel } from './dues-format';

  /**
   * RX-69: preview a dues reminder before it goes, then send it. Shows the
   * message as the customer will read it (the statement link is a
   * placeholder: each customer gets their own), who gets it by which channel
   * (masked hints only: last 4 of a phone, `p•••@gmail.com`), and who is
   * skipped and why. Sending is real: every customer listed with a channel
   * gets an email (or text) with their statement link.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    customerIds: readonly string[];
    onSent?: () => void;
  }
  let { open = $bindable(false), client, businessId, customerIds, onSent }: Props = $props();
  const queryClient = useQueryClient();

  const ids = $derived([...customerIds]);
  const preview = createQuery(() => ({
    queryKey: ['biz', businessId, 'receivables', 'reminders', 'preview', ids] as const,
    queryFn: () => previewDuesReminders(client, { businessId }, ids),
    enabled: open && ids.length > 0,
    staleTime: 0,
    gcTime: 0,
  }));
  const data = $derived(preview.data ?? null);
  const going = $derived((data?.recipients ?? []).filter((r) => !r.skip));
  const skipped = $derived((data?.recipients ?? []).filter((r) => !!r.skip));

  let busy = $state(false);
  let error = $state<string | null>(null);
  $effect(() => {
    if (open) error = null;
  });

  const money = (r: DuesReminderRecipient, v: string) => formatMoney(v, r.currency);

  async function send() {
    if (busy || !going.length) return;
    busy = true;
    error = null;
    try {
      const res = await sendDuesReminders(
        client,
        { businessId },
        going.map((r) => r.customerId),
      );
      await queryClient.invalidateQueries({ queryKey: receivableKeys.all(businessId) });
      if (res.sent > 0) toast.success(m.finance_dues_toast_sent({ count: res.sent }));
      if (res.failed > 0) toast.error(m.finance_dues_toast_failed({ count: res.failed }));
      if (res.sent === 0 && res.failed === 0) toast.info(m.finance_dues_toast_none());
      open = false;
      onSent?.();
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-2xl" data-dues-preview>
    <Dialog.Header>
      <Dialog.Title>{m.finance_dues_preview_title()}</Dialog.Title>
      <Dialog.Description>{m.finance_dues_preview_desc()}</Dialog.Description>
    </Dialog.Header>

    {#if preview.isPending}
      <div class="flex flex-col gap-3" aria-hidden="true">
        <Skeleton class="h-5 w-2/3" />
        <Skeleton class="h-24 w-full" />
        <Skeleton class="h-5 w-1/2" />
        <Skeleton class="h-5 w-1/3" />
      </div>
    {:else if preview.isError || !data}
      <Alert tone="destructive" title={m.finance_dues_preview_error()}>
        {#snippet actions()}<Button variant="outline" size="sm" onclick={() => preview.refetch()}
            >{m.common_retry()}</Button
          >{/snippet}
      </Alert>
    {:else}
      <div class="flex max-h-[60vh] flex-col gap-6 overflow-y-auto">
        <section aria-labelledby="dues-msg" class="flex flex-col gap-2">
          <h3 id="dues-msg" class="text-sm font-medium text-muted-foreground">
            {m.finance_dues_preview_message()}
          </h3>
          <div class="flex flex-col gap-2 rounded-lg bg-muted px-4 py-3 text-sm" data-dues-message>
            <p class="font-medium text-foreground">{data.message.subject}</p>
            <p class="text-base font-semibold text-foreground">{data.message.heading}</p>
            {#each data.message.paragraphs as para, i (i)}
              <p class="text-foreground">{para}</p>
            {/each}
            <p>
              <Badge tone="primary">{data.message.actionLabel}</Badge>
            </p>
            <p class="text-xs text-muted-foreground">{data.message.footer}</p>
          </div>
          {#if data.message.sms}
            <p class="text-xs text-muted-foreground">{m.finance_dues_preview_sms()}</p>
            <p class="rounded-lg bg-muted px-4 py-3 text-sm text-foreground">{data.message.sms}</p>
          {/if}
          <p class="text-xs text-muted-foreground">{m.finance_dues_preview_link_note()}</p>
        </section>

        <section aria-labelledby="dues-to" class="flex flex-col gap-1">
          <h3 id="dues-to" class="text-sm font-medium text-muted-foreground">
            {m.finance_dues_preview_to({ count: going.length })}
          </h3>
          <ul class="divide-y border-y">
            {#each going as r (r.customerId)}
              <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
                <div class="flex min-w-0 flex-col">
                  <span class="truncate font-medium text-foreground">{r.name}</span>
                  <span class="text-xs text-muted-foreground">
                    {#each r.routes as route, i (route.channel)}{i > 0 ? ' · ' : ''}{channelLabel(
                        route.channel,
                      )}
                      {route.to}{/each}
                  </span>
                </div>
                <div class="flex flex-col items-end text-sm tabular-nums">
                  <span class="text-foreground">{money(r, r.balance)}</span>
                  {#if r.lastRemindedAt}
                    <span class="text-xs text-muted-foreground"
                      >{m.finance_dues_last_reminded({
                        when: formatDateTime(r.lastRemindedAt),
                      })}</span
                    >
                  {/if}
                </div>
              </li>
            {:else}
              <li class="py-3 text-sm text-muted-foreground">{m.finance_dues_preview_nobody()}</li>
            {/each}
          </ul>
        </section>

        {#if skipped.length}
          <section aria-labelledby="dues-skip" class="flex flex-col gap-1">
            <h3 id="dues-skip" class="text-sm font-medium text-muted-foreground">
              {m.finance_dues_preview_skipped({ count: skipped.length })}
            </h3>
            <ul class="divide-y border-y">
              {#each skipped as r (r.customerId)}
                <li class="flex items-center justify-between gap-4 py-3 text-sm">
                  <span class="truncate text-foreground">{r.name}</span>
                  <span class="text-muted-foreground">{skipLabel(r.skip)}</span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
      </div>
    {/if}

    {#if error}<Alert tone="destructive">{error}</Alert>{/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
      <Button onclick={send} loading={busy} disabled={!going.length || preview.isPending}
        >{#if !busy}<Icon name="mail" size={16} />{/if}{m.finance_dues_send_count({
          count: going.length,
        })}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
