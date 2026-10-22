<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Field, Icon, Skeleton, Switch } from '@ocopus/ui';
  import {
    fetchMyNotifications,
    formatDate,
    removeMyPushDevice,
    updateMyNotifications,
    withGuestNotifySwitch,
    type GuestNotifySettings,
  } from '@ocopus/client-core';
  import {
    GUEST_NOTIFY_MATRIX,
    type GuestNotifyChannel,
    type GuestNotifyType,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import { storeClient } from '$lib/store/customer.svelte';
  import { GuestPush } from '$lib/store/guest-push.svelte';

  /**
   * How you hear from Luna (CX10, consumer-pages-plan v2 §5.6, §10): this
   * browser's notifications (one tap, and only then does the browser ask),
   * then each kind of message with its channels, the offers line (never
   * sent unless you say yes at a place), and the browsers that have
   * notifications on. Every switch saves as it moves; a failed save puts it
   * back and says so.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;

  type Load =
    { state: 'loading' } | { state: 'ready'; value: GuestNotifySettings } | { state: 'error' };
  let view = $state<Load>({ state: 'loading' });

  async function load() {
    try {
      view = { state: 'ready', value: await fetchMyNotifications(storeClient()) };
    } catch {
      if (view.state !== 'ready') view = { state: 'error' };
    }
  }

  const browserPush = new GuestPush(null);
  onMount(() => {
    void load();
    void browserPush.start();
  });

  // ── The kinds and their channels ────────────────────────────────────────
  const kinds = $derived<
    {
      type: GuestNotifyType;
      title: string;
      body: string;
      icon: 'orders' | 'calendar-add' | 'reviews';
    }[]
  >([
    {
      type: 'orders',
      title: m.store_acct_notify_orders(),
      body: m.store_acct_notify_orders_body(),
      icon: 'orders',
    },
    {
      type: 'bookings',
      title: m.store_acct_notify_bookings(),
      body: m.store_acct_notify_bookings_body(),
      icon: 'calendar-add',
    },
    {
      type: 'reviewReplies',
      title: m.store_acct_notify_replies(),
      body: m.store_acct_notify_replies_body(),
      icon: 'reviews',
    },
  ]);

  function channelLabel(c: GuestNotifyChannel): string {
    return c === 'email'
      ? m.store_acct_notify_email()
      : c === 'push'
        ? m.store_acct_notify_push()
        : m.store_acct_notify_sms();
  }
  function channelHint(
    type: GuestNotifyType,
    c: GuestNotifyChannel,
    s: GuestNotifySettings,
  ): string {
    if (c === 'email')
      return s.email.available && s.email.address
        ? m.store_acct_notify_email_to({ email: s.email.address })
        : m.store_acct_notify_email_none();
    if (c === 'push') return m.store_acct_notify_push_hint();
    return type === 'bookings'
      ? m.store_acct_notify_sms_booking_hint()
      : m.store_acct_notify_sms_hint();
  }
  /** Channels the page offers for a type: push only when the server has it. */
  function channelsOf(
    type: GuestNotifyType,
    s: GuestNotifySettings,
  ): readonly GuestNotifyChannel[] {
    return GUEST_NOTIFY_MATRIX[type].filter((c) => c !== 'push' || s.push.available);
  }

  let saving = $state<string | null>(null);
  let saveError = $state(false);
  let announce = $state('');

  async function flip(type: GuestNotifyType, channel: GuestNotifyChannel, on: boolean) {
    if (view.state !== 'ready') return;
    const before = view.value;
    const key = `${type}.${channel}`;
    saving = key;
    saveError = false;
    // Cleared first, so a second save is announced too.
    announce = '';
    view = {
      state: 'ready',
      value: { ...before, prefs: withGuestNotifySwitch(before.prefs, type, channel, on) },
    };
    try {
      const saved = await updateMyNotifications(storeClient(), view.value.prefs);
      view = { state: 'ready', value: saved };
      announce = m.store_acct_notify_saved();
    } catch {
      view = { state: 'ready', value: before };
      saveError = true;
      announce = '';
    } finally {
      if (saving === key) saving = null;
    }
  }

  function isOn(
    s: GuestNotifySettings,
    type: GuestNotifyType,
    channel: GuestNotifyChannel,
  ): boolean {
    const row = s.prefs[type] as Partial<Record<GuestNotifyChannel, boolean>>;
    return row?.[channel] !== false;
  }

  // ── This browser ────────────────────────────────────────────────────────
  const browserOn = $derived(browserPush.status === 'on');
  const browserShown = $derived(
    browserPush.status !== 'checking' && browserPush.status !== 'hidden',
  );
  /** What the guest asked for while the browser decides; then the real state (a dismissed prompt flips it back). */
  let browserPending = $state(false);
  const browserChecked = $derived(browserPush.status === 'busy' ? browserPending : browserOn);
  async function toggleBrowser(next: boolean) {
    browserPending = next;
    if (next) await browserPush.turnOn();
    else await browserPush.turnOff();
    void load();
  }

  // ── Devices ─────────────────────────────────────────────────────────────
  let removing = $state<string | null>(null);
  let removeError = $state(false);
  let devicesHeading = $state<HTMLElement | null>(null);
  async function remove(id: string) {
    removing = id;
    removeError = false;
    try {
      if (id === browserPush.localId) await browserPush.turnOff();
      else await removeMyPushDevice(storeClient(), id);
      if (view.state === 'ready') {
        view = {
          state: 'ready',
          value: { ...view.value, devices: view.value.devices.filter((d) => d.id !== id) },
        };
      }
      // The row is gone: keep keyboard and screen-reader users in the list.
      devicesHeading?.focus();
    } catch {
      removeError = true;
    } finally {
      removing = null;
    }
  }
</script>

<svelte:head
  ><title>{m.store_acct_title({ section: m.store_acct_notifications(), name: appName })}</title
  ></svelte:head
>

<h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">
  {m.store_acct_notifications()}
</h1>
<p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">
  {m.store_acct_notifications_intro({ name: appName })}
</p>

<!-- This browser: shown once we know what it can do; hidden when the server has no push. -->
{#if browserShown}
  <section
    class="mt-8"
    aria-labelledby="notify-browser"
    data-testid="notify-browser"
    data-state={browserPush.status}
  >
    <h2 id="notify-browser" class="text-sm font-medium text-muted-foreground">
      {m.store_acct_notify_browser_title()}
    </h2>
    <div class="mt-2 border-y border-border py-4">
      <Field.Root
        orientation="horizontal"
        class="flex-nowrap items-start justify-between gap-4"
        disabled={browserPush.status === 'unsupported' ||
          browserPush.status === 'blocked' ||
          browserPush.status === 'busy'}
      >
        <div class="flex min-w-0 flex-1 gap-3">
          <Icon
            name={browserPush.status === 'blocked' ? 'bell-off' : 'notifications'}
            size={24}
            class="mt-0.5 shrink-0 text-muted-foreground"
          />
          <div class="min-w-0">
            {#if browserPush.status === 'unsupported'}
              <p class="text-[0.9375rem] font-medium">{m.store_acct_notify_browser_label()}</p>
            {:else}
              <Field.Label class="text-[0.9375rem] font-medium"
                >{m.store_acct_notify_browser_label()}</Field.Label
              >
            {/if}
            <Field.Description class="mt-0.5 text-sm leading-6 text-pretty">
              {#if browserPush.status === 'unsupported'}
                {m.store_acct_notify_browser_unsupported()}
              {:else if browserPush.status === 'blocked'}
                {m.store_acct_notify_browser_blocked()}
              {:else}
                {m.store_acct_notify_browser_body({ name: appName })}
              {/if}
            </Field.Description>
          </div>
        </div>
        {#if browserPush.status !== 'unsupported'}
          <Switch
            checked={browserChecked}
            onCheckedChange={(v) => void toggleBrowser(v)}
            class="mt-1"
            data-testid="notify-browser-switch"
          />
        {/if}
      </Field.Root>
      {#if browserPush.failed}
        <p class="mt-2 pl-9 text-sm text-destructive" role="alert">
          {m.store_acct_notify_browser_failed()}
        </p>
      {/if}
    </div>
  </section>
{/if}

<section class="mt-8" aria-labelledby="notify-kinds">
  <h2 id="notify-kinds" class="text-sm font-medium text-muted-foreground">
    {m.store_acct_notify_kinds()}
  </h2>

  {#if view.state === 'loading'}
    <div class="mt-2 divide-y divide-border border-y border-border" aria-busy="true">
      {#each [0, 1, 2] as i (i)}
        <div class="flex flex-col gap-3 py-5">
          <Skeleton class="h-5 w-40" />
          <Skeleton class="h-4 w-64 max-w-full" />
          <div class="mt-1 flex items-center justify-between">
            <Skeleton class="h-4 w-24" /><Skeleton class="h-6 w-10 rounded-full" />
          </div>
          <div class="flex items-center justify-between">
            <Skeleton class="h-4 w-32" /><Skeleton class="h-6 w-10 rounded-full" />
          </div>
        </div>
      {/each}
    </div>
  {:else if view.state === 'error'}
    <div class="mt-2 flex items-center justify-between gap-3 border-y border-border py-4 text-sm">
      <p class="text-muted-foreground">{m.store_account_failed()}</p>
      <Button variant="outline" size="sm" onclick={load}>{m.common_retry()}</Button>
    </div>
  {:else}
    {@const s = view.value}
    <div class="mt-2 divide-y divide-border border-y border-border" data-testid="notify-kinds">
      {#each kinds as k (k.type)}
        <fieldset class="py-5" data-kind={k.type} aria-describedby="notify-{k.type}-body">
          <legend class="sr-only">{k.title}</legend>
          <div class="flex gap-3">
            <Icon name={k.icon} size={24} class="mt-0.5 shrink-0 text-muted-foreground" />
            <div class="min-w-0">
              <p class="text-[0.9375rem] font-semibold" aria-hidden="true">{k.title}</p>
              <p id="notify-{k.type}-body" class="mt-0.5 text-sm leading-6 text-muted-foreground">
                {k.body}
              </p>
            </div>
          </div>
          <ul class="mt-3 flex flex-col pl-9">
            {#each channelsOf(k.type, s) as c (c)}
              {@const disabled = c === 'email' && !s.email.available}
              <li>
                <Field.Root
                  orientation="horizontal"
                  class="min-h-14 flex-nowrap items-center justify-between gap-4 py-1.5"
                  {disabled}
                >
                  <div class="min-w-0">
                    <Field.Label class="text-sm font-medium">{channelLabel(c)}</Field.Label>
                    <Field.Description class="text-sm leading-5 break-words"
                      >{channelHint(k.type, c, s)}</Field.Description
                    >
                  </div>
                  <Switch
                    checked={!disabled && isOn(s, k.type, c)}
                    disabled={disabled || saving === `${k.type}.${c}`}
                    onCheckedChange={(v) => void flip(k.type, c, v)}
                    data-switch="{k.type}.{c}"
                  />
                </Field.Root>
              </li>
            {/each}
          </ul>
        </fieldset>
      {/each}

      <div class="flex items-start gap-3 py-5" data-testid="notify-offers">
        <Icon name="campaigns" size={24} class="mt-0.5 shrink-0 text-muted-foreground" />
        <div class="min-w-0 flex-1">
          <p class="text-[0.9375rem] font-semibold">{m.store_acct_notify_offers()}</p>
          <p class="mt-0.5 text-sm leading-6 text-muted-foreground">
            {m.store_acct_notify_offers_body({ name: appName })}
          </p>
        </div>
        <span class="shrink-0 pt-0.5 text-sm font-medium text-muted-foreground"
          >{m.store_acct_notify_off()}</span
        >
      </div>
    </div>
    {#if saveError}
      <p class="mt-3 text-sm text-destructive" role="alert">{m.store_acct_notify_save_failed()}</p>
    {/if}
    <p class="mt-3 text-sm leading-6 text-muted-foreground">
      {m.store_acct_notify_transactional()}
    </p>
  {/if}
</section>

{#if view.state === 'ready' && view.value.push.available}
  {@const s = view.value}
  <section class="mt-8" aria-labelledby="notify-devices" data-testid="notify-devices">
    <h2
      id="notify-devices"
      class="text-sm font-medium text-muted-foreground"
      tabindex="-1"
      bind:this={devicesHeading}
    >
      {m.store_acct_notify_devices()}
    </h2>
    {#if s.devices.length === 0}
      <p class="mt-2 border-y border-border py-4 text-sm leading-6 text-muted-foreground">
        {m.store_acct_notify_devices_empty()}
      </p>
    {:else}
      <ul class="mt-2 divide-y divide-border border-y border-border">
        {#each s.devices as d (d.id)}
          {@const mine = d.id === browserPush.localId}
          <li class="flex items-center gap-3 py-3" data-device={d.id}>
            <Icon name="device-phone" size={24} class="shrink-0 text-muted-foreground" />
            <div class="min-w-0 flex-1">
              <p class="text-sm font-medium break-words">
                {d.deviceLabel}
                {#if mine}<span class="ml-1 font-normal text-muted-foreground"
                    >· {m.store_acct_notify_device_this()}</span
                  >{/if}
              </p>
              <p class="text-sm text-muted-foreground">
                {m.store_acct_notify_device_meta({
                  added: formatDate(d.createdAt),
                  used: formatDate(d.lastUsedAt),
                })}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              class="min-h-11 shrink-0 rounded-full"
              loading={removing === d.id}
              aria-label={m.store_acct_notify_device_remove_label({ device: d.deviceLabel })}
              onclick={() => remove(d.id)}
            >
              {m.store_acct_notify_device_remove()}
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if removeError}
      <p class="mt-2 text-sm text-destructive" role="alert">{m.store_acct_notify_save_failed()}</p>
    {/if}
  </section>
{/if}

<p class="sr-only" role="status" aria-live="polite">{announce}</p>
