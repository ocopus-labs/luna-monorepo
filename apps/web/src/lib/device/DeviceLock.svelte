<script lang="ts">
  import { browserStorage, clearUserStorage } from '@ocopus/client-core';
  import { OFFLINE_PIN_LENGTH } from '@ocopus/domain/browser';
  import { Alert, Button, ConfirmDialog, Field, Icon, Input, Keypad, RadioGroup } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { publicEnv } from '$lib/env';
  import { grantPeople } from '$lib/offline/write-gate.svelte';
  import { offlineOutbox } from '$lib/offline/outbox.svelte';
  import { bearerTransport } from '$lib/session/transport';
  import Brand from '$lib/shell/Brand.svelte';
  import { appLock } from './app-lock.svelte';

  /**
   * The app's lock screen (TAURI-04, evolved for OFF-02c: offline-write-brief
   * §6.5, §12.1). Shown instead of the app while the native side holds the
   * session token back. Anyone with a device PIN here picks their name and
   * enters their 6-digit PIN; the PIN is checked natively and only the
   * outcome comes back.
   *
   * - The person signed in gets the app back as it was.
   * - Someone else (an offline user switch on a shared till) gets the app
   *   offline as themselves: the native side keeps the signed-in person's
   *   token from them, so they never act online as someone else. To go
   *   online they sign in with their own password.
   * - Five wrong PINs lock that person's PIN for 15 minutes; five more after
   *   that lock it until they sign in online.
   *
   * Touch targets are 48 px (a till screen).
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  let people = $state<{ uid: string; name: string }[]>([]);
  let chosen = $state<string>('');
  let pin = $state('');
  let error = $state<string | null>(null);
  let lockedUntil = $state<number | null>(null);
  let needsOnline = $state(false);
  let busy = $state(false);
  let confirmSignOut = $state(false);
  let now = $state(Date.now());

  onMount(() => {
    void grantPeople()
      .then((staff) => (people = staff.map((s) => ({ uid: s.uid, name: s.name }))))
      .catch(() => undefined);
  });

  const withPin = $derived(appLock.status?.users ?? []);
  const sessionUser = $derived(appLock.status?.sessionUser ?? null);
  const options = $derived(
    withPin
      .map((u, i) => {
        const named = people.find((p) => p.uid === u.userId)?.name;
        const self = u.userId === sessionUser;
        return {
          value: u.userId,
          label: named ?? (self ? 'Signed in on this device' : `Team member ${i + 1}`),
          description: self
            ? 'Signed in here'
            : 'Offline only: to go online, they sign in with their password',
        };
      })
      .sort((a, b) => Number(b.value === sessionUser) - Number(a.value === sessionUser)),
  );
  $effect(() => {
    if (!chosen && options.length) chosen = options[0]!.value;
  });
  const chosenUser = $derived(withPin.find((u) => u.userId === chosen) ?? null);
  const chosenNeedsOnline = $derived(needsOnline || chosenUser?.needsOnline === true);
  const chosenLock = $derived.by(() => {
    const until = lockedUntil ?? chosenUser?.lockedUntil ?? null;
    return until && until > now ? until : null;
  });
  // A lock ends on screen when its time is up (no tap needed).
  $effect(() => {
    const until = lockedUntil ?? chosenUser?.lockedUntil ?? null;
    if (!until || until <= now) return;
    const t = setTimeout(
      () => {
        now = Date.now();
        lockedUntil = null;
        void appLock.refresh().catch(() => undefined);
      },
      until - Date.now() + 250,
    );
    return () => clearTimeout(t);
  });

  const at = (ms: number) => {
    try {
      return new Intl.DateTimeFormat('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(ms);
    } catch {
      return '';
    }
  };

  const announce = $derived(
    error ??
      (chosenNeedsOnline
        ? 'This PIN is locked until you sign in online.'
        : chosenLock
          ? `This PIN is locked until ${at(chosenLock)}.`
          : ''),
  );

  function pick(uid: string) {
    chosen = uid;
    pin = '';
    error = null;
    lockedUntil = null;
    needsOnline = false;
  }

  async function submit(event?: SubmitEvent) {
    event?.preventDefault();
    if (!chosen) return;
    if (!new RegExp(`^\\d{${OFFLINE_PIN_LENGTH}}$`).test(pin)) {
      error = `Enter your ${OFFLINE_PIN_LENGTH}-digit PIN`;
      return;
    }
    busy = true;
    error = null;
    const entered = pin;
    pin = '';
    try {
      const outcome = await appLock.unlock(chosen, entered);
      if (outcome.kind === 'wrong') {
        error =
          outcome.remaining === 1
            ? 'Wrong PIN. One more wrong try locks this PIN.'
            : `Wrong PIN. ${outcome.remaining} tries left.`;
        return;
      }
      if (outcome.kind === 'locked-out') {
        now = Date.now();
        lockedUntil = outcome.until;
        // Uploaded as an `audit.event` for the manager (OFF-04, §6.5).
        offlineOutbox.noteLockout(chosen);
        return;
      }
      if (outcome.kind === 'needs-online') {
        needsOnline = true;
        return;
      }
      location.reload();
    } catch {
      error = 'Couldn’t check the PIN. Try again.';
    } finally {
      busy = false;
    }
  }

  function key(k: string) {
    if (k === 'back') pin = pin.slice(0, -1);
    else if (k !== '00' && pin.length < OFFLINE_PIN_LENGTH) pin += k;
    if (pin.length === OFFLINE_PIN_LENGTH && !busy) void submit();
  }

  async function signOut() {
    busy = true;
    try {
      await bearerTransport()?.forgetSession();
      clearUserStorage(browserStorage());
    } finally {
      location.assign('/login');
    }
  }
</script>

<div
  data-device-lock
  class="fixed inset-0 z-100 flex flex-col overflow-y-auto bg-background px-6 py-6 sm:px-10"
>
  <Brand name={appName} />
  <main class="flex flex-1 items-center justify-center py-8">
    <section aria-labelledby="lock-title" class="flex w-full max-w-sm flex-col gap-6">
      <div class="flex flex-col gap-2">
        <Icon name="lock" size={24} class="text-muted-foreground" />
        <h1
          id="lock-title"
          class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground"
        >
          {appName} is locked
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          {options.length > 1
            ? 'Pick your name and enter your PIN. It works without the internet too.'
            : 'Enter your PIN to carry on. It works without the internet too.'}
        </p>
      </div>
      <p class="sr-only" role="status" aria-live="assertive">{announce}</p>

      {#if options.length > 1}
        <RadioGroup
          variant="card"
          value={chosen}
          {options}
          onValueChange={pick}
          aria-label="Who’s using the app"
        />
      {/if}

      {#if chosenNeedsOnline}
        <Alert tone="warning" title="This PIN is locked">
          Too many wrong PINs. Sign in with your password when you’re online to use it again.
        </Alert>
      {:else if chosenLock}
        <Alert tone="warning" title="This PIN is locked">
          Too many wrong PINs. Try again at {at(chosenLock)}, or sign in with your password when
          you’re online.
        </Alert>
      {:else}
        <form class="flex flex-col gap-5" onsubmit={submit} novalidate autocomplete="off">
          <Field.Root invalid={!!error} required>
            <Field.Label>PIN</Field.Label>
            <Input
              type="password"
              inputmode="numeric"
              autocomplete="off"
              data-1p-ignore
              data-lpignore="true"
              maxlength={OFFLINE_PIN_LENGTH}
              bind:value={pin}
              oninput={(e) =>
                (pin = e.currentTarget.value.replace(/\D/g, '').slice(0, OFFLINE_PIN_LENGTH))}
              class="h-12 text-lg tracking-[0.4em]"
            />
            {#if error}<Field.Error message={error} />{/if}
          </Field.Root>
          <Keypad label="PIN" pin onKey={key} disabled={busy} />
          <Button type="submit" size="touch" block loading={busy}>Unlock</Button>
        </form>
      {/if}

      <Button
        variant="link"
        size="touch"
        class="self-start px-0"
        onclick={() => (confirmSignOut = true)}
        disabled={busy}
      >
        Sign in with a password instead
      </Button>
    </section>
  </main>
</div>

<ConfirmDialog
  bind:open={confirmSignOut}
  title="Sign out of this device?"
  description="This signs {appName} out here. Signing back in needs the internet."
  confirmLabel="Sign out"
  tone="destructive"
  onConfirm={signOut}
/>
