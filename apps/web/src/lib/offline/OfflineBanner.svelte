<script lang="ts">
  import { browserStorage, clearUserStorage } from '@ocopus/client-core';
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
      return new Intl.DateTimeFormat('en-IN', {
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
      const title = `Offline · showing what this device saved${savedAt ? ` at ${savedAt}` : ''}${
        toSend > 0 ? ` · ${toSend} to send` : ''
      }.`;
      if (
        !gate ||
        (!gate.ok &&
          ['unsupported', 'not-shared', 'no-grant', 'grant-invalid'].includes(gate.reason))
      ) {
        return {
          tone: 'warning',
          title,
          body: 'Orders, payments and changes wait for the connection.',
        };
      }
      if (gate.ok) {
        const soon = gate.expiringSoon && until ? ` Connect before ${until} to keep billing.` : '';
        const who = until
          ? `${gate.staff.name} can sell offline until ${until}.`
          : `${gate.staff.name} can sell offline.`;
        return {
          tone: 'warning',
          title,
          body: offlineOutbox.runtime
            ? `${who} Orders, KOTs and payments (cash, card on the terminal, UPI on the QR) stay on this device and send when the connection is back.${soon}`
            : `${who} New orders and payments wait for the connection.${soon}`,
        };
      }
      switch (gate.reason) {
        case 'clock-back':
          return {
            tone: 'destructive',
            title,
            body: 'The device clock changed, so offline billing is stopped. Connect to the internet to continue.',
          };
        case 'grant-expired':
          return {
            tone: 'destructive',
            title,
            body: 'Offline billing stopped. Connect to the internet to continue.',
          };
        case 'not-in-grant':
          return {
            tone: 'warning',
            title,
            body: 'The person unlocked here can’t sell offline on this device.',
          };
        default:
          return {
            tone: 'warning',
            title,
            body:
              (appLock.status?.users.length ?? 0) > 0
                ? `Unlock with your PIN to sell offline${until ? ` until ${until}` : ''}.`
                : 'To sell offline, set a device PIN in This device while online.',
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
    aria-label="Offline"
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
        To go online, {gate?.ok ? `${gate.staff.name} signs` : 'they sign'} in with their own password.
      {/if}
    </p>
    <div class="flex flex-wrap gap-2">
      {#if canUnlock}
        <Button size={touch ? 'touch' : 'sm'} onclick={lock}>
          <Icon name="lock" size={16} />Unlock with PIN
        </Button>
      {:else if gate?.ok}
        <Button size={touch ? 'touch' : 'sm'} variant="outline" onclick={lock}>
          <Icon name="lock" size={16} />Switch person
        </Button>
      {/if}
      {#if someoneElse}
        <Button
          size={touch ? 'touch' : 'sm'}
          variant="outline"
          onclick={() => (confirmSignIn = true)}>Sign in</Button
        >
      {:else}
        <Button size={touch ? 'touch' : 'sm'} variant="outline" loading={retrying} onclick={retry}
          >Try again</Button
        >
      {/if}
    </div>
  </section>
  <p class="sr-only" role="status">{notice.tone === 'destructive' ? notice.title : ''}</p>
  <ConfirmDialog
    bind:open={confirmSignIn}
    title="Sign out the person signed in here?"
    description="Signing in needs the internet. Until it’s back, this device stays read only."
    confirmLabel="Sign out"
    tone="destructive"
    onConfirm={signIn}
  />
{/if}
