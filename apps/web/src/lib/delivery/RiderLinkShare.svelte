<script lang="ts">
  import {
    callNumber,
    dateKey,
    formatDateTime,
    formatTime,
    issueRiderLink,
    type DeliveryBoardItem,
    type RiderLink,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, CopyButton, Icon } from '@ocopus/ui';
  import type { DeliveryWorkspace } from './workspace';
  import { deliveryWriteMessage } from './workspace';

  /**
   * Share the rider link (plan §6.2, CX6): the rider's page on the guest
   * host (`/r/<token>`, built in CX7) with Copy, a WhatsApp share intent (no
   * API: `wa.me`, to the driver's number when we have it) and the phone's
   * own share sheet. The URL is only in the answer to the share call, so a
   * reload shows "active until …" and a new share rotates the token.
   */
  interface Props {
    item: DeliveryBoardItem;
    w: DeliveryWorkspace;
    disabled?: boolean;
    onIssued?: () => void;
  }

  let { item, w, disabled = false, onIssued }: Props = $props();

  let link = $state<RiderLink | null>(null);
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let forId = $state<string | null>(null);

  // A different delivery in the panel forgets the last link.
  $effect(() => {
    if (forId !== item.id) {
      forId = item.id;
      link = null;
      failure = null;
    }
  });

  const tz = $derived(w.page.timezone);
  // Today: just the time; a link that runs past midnight says which day.
  const expiry = (iso: string | null) =>
    !iso
      ? ''
      : dateKey(iso, { timeZone: tz }) === dateKey(Date.now(), { timeZone: tz })
        ? formatTime(iso, { timeZone: tz })
        : formatDateTime(iso, { timeZone: tz });
  const call = $derived(callNumber(item.order));
  const shareText = $derived(
    link
      ? m.dlv_rider_share_text({ call, business: w.page.businessName, url: link.url })
      : '',
  );
  const waDigits = $derived(item.driver?.phone.replace(/\D/g, '') ?? '');
  const waHref = $derived(
    link ? `https://wa.me/${waDigits}?text=${encodeURIComponent(shareText)}` : '',
  );
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;

  async function issue() {
    busy = true;
    failure = null;
    try {
      link = await issueRiderLink(w.client, w.page.businessId, item.id);
      onIssued?.();
    } catch (e) {
      failure = deliveryWriteMessage(e);
    } finally {
      busy = false;
    }
  }

  async function share() {
    if (!link) return;
    try {
      await navigator.share({ title: m.dlv_rider_share_title({ call }), text: shareText, url: link.url });
    } catch {
      /* the share sheet was closed */
    }
  }
</script>

<section class="flex flex-col gap-3" aria-labelledby="rider-link-{item.id}" data-testid="rider-link">
  <div class="flex flex-col gap-0.5">
    <h3 id="rider-link-{item.id}" class="text-[0.9375rem] font-semibold text-foreground">
      {m.dlv_rider_link_title()}
    </h3>
    <p class="text-[0.8125rem] text-muted-foreground">{m.dlv_rider_link_desc()}</p>
  </div>

  {#if link}
    <code
      class="block w-full rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs break-all text-foreground"
      data-testid="rider-link-url">{link.url}</code
    >
    <p class="text-[0.8125rem] text-muted-foreground tabular-nums">
      {m.dlv_rider_link_expires({ time: expiry(link.expiresAt) })}
    </p>
    <div class="flex flex-wrap gap-2">
      <CopyButton
        value={link.url}
        label={m.dlv_rider_link_copy()}
        variant="outline"
        size="sm"
      />
      <Button variant="outline" size="sm" href={waHref} target="_blank" rel="noopener">
        <Icon name="chat" size={16} />
        {m.dlv_rider_link_whatsapp()} <span class="sr-only">{m.settings_new_tab()}</span>
      </Button>
      {#if canShare}
        <Button variant="outline" size="sm" onclick={share}>
          <Icon name="share" size={16} />
          {m.dlv_rider_link_share()}
        </Button>
      {/if}
    </div>
  {:else}
    {#if item.riderLinkActive && item.riderLinkExpiresAt}
      <p class="text-[0.8125rem] text-foreground tabular-nums">
        {m.dlv_rider_link_active({ time: expiry(item.riderLinkExpiresAt) })}
      </p>
    {/if}
    <div>
      <Button variant="outline" onclick={issue} loading={busy} disabled={disabled || busy}>
        <Icon name="link" size={16} />
        {item.riderLinkActive ? m.dlv_rider_link_new() : m.dlv_rider_link_make()}
      </Button>
    </div>
    {#if item.riderLinkActive}
      <p class="text-[0.75rem] text-muted-foreground">{m.dlv_rider_link_rotates()}</p>
    {/if}
  {/if}
  {#if failure}<p class="text-[0.8125rem] text-destructive" role="alert">{failure}</p>{/if}
</section>
