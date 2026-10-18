<script lang="ts">
  import { browserStorage, clearUserStorage, uiDateLocale } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, ConfirmDialog, Icon } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { appLock } from '$lib/device/app-lock.svelte';
  import { bearerTransport } from '$lib/session/transport';
  import { offlineMode } from './read-only.svelte';
  import { reachability } from './reachability.svelte';
  import { offlineState } from './status.svelte';
  import { offlineWrite } from './write-gate.svelte';
  import { offlineOutbox } from './outbox.svelte';

  /**
   * The offline notice (READ-08, read-layer-brief §6.3; OFF-02c,
   * offline-write-brief §12.2): the app opened from what this device saved,
   * with no network. It is a labelled region, not a live alert (it stays on
   * every screen while offline). `touch` gives the work surfaces (the till,
   * the KDS, the host view) their 48 px target.
   *
   * On a shared device in the app it also says where offline selling stands
   * (`canWriteOffline`): unlocked for whom and until when, the clock warning,
   * the grant running out, or an unlock button. Selling offline itself
   * arrives with the outbox (OFF-03): until then orders and payments still
   * wait for the connection, and the banner says so.
   */
  let { touch = false }: { touch?: boolean } = $props();
  let retrying = $state(false);

  const gate = $derived(offlineWrite.gate);
  const tz = $derived(gate?.ok ? gate.claims.tz : (gate?.claims?.tz ?? offlineState.timeZone));

  function fmt(at: number | null, withDay = false): string | null {
    if (!at) return null;
    try {
      return new Intl.DateTimeFormat(uiDateLocale(), {
        ...(withDay ? { weekday: 'short' as const } : {}),
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: tz,
      }).format(at);
    } catch {
      return null;
    }
  }

  const savedAt = $derived(fmt(offlineState.savedAt));
  const until = $derived(fmt(gate?.ok ? gate.expiresAt : (gate?.expiresAt ?? null), true));
  // OFF-04b: what this device still has to send (orders, KOTs, payments).
  const toSend = $derived(offlineOutbox.unsent());
  const sessionUser = $derived(appLock.status?.sessionUser ?? null);
  const activeUser = $derived(appLock.activeUser);
  const someoneElse = $derived(!!activeUser && !!sessionUser && activeUser !== sessionUser);
  const canUnlock = $derived(
    !!gate &&
      !gate.ok &&
      (gate.reason === 'not-unlocked' || gate.reason === 'not-in-grant') &&
      (appLock.status?.users.length ?? 0) > 0,
  );

  /**
   * One calm line (OFF-04b): "Offline · showing what this device saved at
   * 10:42 · 3 to send", then one sentence on whether this device can sell
   * offline right now. Red only when offline billing actually stopped.
   */
  const notice = $derived.by(
    (): { tone: 'warning' | 'destructive'; title: string; body: string } => {
      const saved = savedAt
        ? m.offline_banner_saved_at({ time: savedAt })
        : m.offline_banner_saved();
      const title =
        toSend > 0
          ? m.offline_banner_title_to_send({ saved, count: toSend })
          : m.offline_banner_title({ saved });
      if (
        !gate ||
        (!gate.ok &&
          ['unsupported', 'not-shared', 'no-grant', 'grant-invalid'].includes(gate.reason))
      ) {
        return {
          tone: 'warning',
          title,
          body: m.offline_banner_wait(),
        };
      }
      if (gate.ok) {
        const soon =
          gate.expiringSoon && until ? ` ${m.offline_sync_connect_before({ time: until })}` : '';
        const who = until
          ? m.offline_banner_can_sell_until({ name: gate.staff.name, time: until })
          : m.offline_banner_can_sell({ name: gate.staff.name });
        return {
          tone: 'warning',
          title,
          body: offlineOutbox.runtime
            ? `${who} ${m.offline_banner_kept_here()}${soon}`
            : `${who} ${m.offline_banner_new_wait()}${soon}`,
        };
      }
      switch (gate.reason) {
        case 'clock-back':
          return {
            tone: 'destructive',
            title,
            body: m.offline_banner_clock(),
          };
        case 'grant-expired':
          return {
            tone: 'destructive',
            title,
            body: m.offline_banner_expired(),
          };
        case 'not-in-grant':
          return {
            tone: 'warning',
            title,
            body: m.offline_banner_not_in_grant(),
          };
        default:
          return {
            tone: 'warning',
            title,
            body:
              (appLock.status?.users.length ?? 0) > 0
                ? until
                  ? m.offline_banner_unlock_until({ time: until })
                  : m.offline_banner_unlock()
                : m.offline_banner_set_pin(),
          };
      }
    },
  );

  async function retry() {
    retrying = true;
    try {
      await offlineWrite.evaluate().catch(() => undefined);
      // A drop while open: ask the server; a cold offline start reloads every load.
      const back = await reachability.check();
      if (back || offlineMode.readOnly) await invalidateAll();
    } finally {
      retrying = false;
    }
  }

  async function lock() {
    await appLock.lockNow().catch(() => undefined);
  }

  let confirmSignIn = $state(false);
  async function signIn() {
    try {
      await bearerTransport()?.forgetSession();
      clearUserStorage(browserStorage());
    } finally {
      location.assign('/login');
    }
  }
</script>

{#if offlineState.active}
  <section
    aria-label={m.offline_sync_offline()}
    data-offline-banner
    data-offline-writable={gate?.ok ? 'true' : 'false'}
    data-offline-reason={gate && !gate.ok ? gate.reason : undefined}
    class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 text-sm sm:px-8 lg:px-12 print:hidden {notice.tone ===
    'destructive'
      ? 'border-destructive/40 bg-destructive-soft text-destructive-soft-foreground'
      : 'border-warning/40 bg-warning-soft text-warning-soft-foreground'}"
  >
    <Icon name={notice.tone === 'destructive' ? 'time' : 'wifi-off'} size={16} class="shrink-0" />
    <p class="min-w-0 flex-1 basis-[18rem]">
      <span class="font-medium">{notice.title}</span>
      {notice.body}
      {#if someoneElse}
        {gate?.ok
          ? m.offline_banner_go_online_named({ name: gate.staff.name })
          : m.offline_banner_go_online()}
      {/if}
    </p>
    <div class="flex flex-wrap gap-2">
      {#if canUnlock}
        <Button size={touch ? 'touch' : 'sm'} onclick={lock}>
          <Icon name="lock" size={16} />{m.offline_unlock_with_pin()}
        </Button>
      {:else if gate?.ok}
        <Button size={touch ? 'touch' : 'sm'} variant="outline" onclick={lock}>
          <Icon name="lock" size={16} />{m.offline_switch_person()}
        </Button>
      {/if}
      {#if someoneElse}
        <Button
          size={touch ? 'touch' : 'sm'}
          variant="outline"
          onclick={() => (confirmSignIn = true)}>{m.offline_sign_in()}</Button
        >
      {:else}
        <Button size={touch ? 'touch' : 'sm'} variant="outline" loading={retrying} onclick={retry}
          >{m.offline_try_again()}</Button
        >
      {/if}
    </div>
  </section>
  <p class="sr-only" role="status">{notice.tone === 'destructive' ? notice.title : ''}</p>
  <ConfirmDialog
    bind:open={confirmSignIn}
    title={m.offline_sign_out_title()}
    description={m.offline_sign_out_body()}
    confirmLabel={m.offline_sign_out()}
    tone="destructive"
    onConfirm={signIn}
  />
{/if}
