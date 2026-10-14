<script lang="ts">
  import { browserStorage, clearUserStorage } from '@ocopus/client-core';
  import { Alert, Button, Field, Icon, Input, Keypad } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { bearerTransport } from '$lib/session/transport';
  import Brand from '$lib/shell/Brand.svelte';
  import { appLock } from './app-lock.svelte';

  /**
   * The desktop app's lock screen (TAURI-04, device PIN). Shown instead of the
   * app while the Rust side holds the session token back; the PIN is checked
   * there. A right PIN reloads the app (its loads failed while locked); five
   * wrong ones end the session on this device, so the next person signs in
   * with their password.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  let pin = $state('');
  let error = $state<string | null>(null);
  let busy = $state(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!/^\d{4,6}$/.test(pin)) {
      error = 'Enter your 4–6 digit PIN';
      return;
    }
    busy = true;
    error = null;
    try {
      const outcome = await appLock.unlock(pin);
      pin = '';
      if (outcome.kind === 'wrong') {
        error =
          outcome.remaining === 1
            ? 'Wrong PIN. One more wrong try signs you out on this device.'
            : `Wrong PIN. ${outcome.remaining} tries left.`;
        return;
      }
      location.reload();
    } catch {
      error = 'Couldn’t check the PIN. Try again.';
    } finally {
      busy = false;
    }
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

<div class="fixed inset-0 z-100 flex flex-col overflow-y-auto bg-background px-6 py-6 sm:px-10">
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
          Enter the PIN set for this sign-in to carry on.
        </p>
      </div>
      <form class="flex flex-col gap-5" onsubmit={submit} novalidate autocomplete="off">
        <Field.Root invalid={!!error} required>
          <Field.Label>PIN</Field.Label>
          <Input
            type="password"
            inputmode="numeric"
            autocomplete="off"
            data-1p-ignore
            data-lpignore="true"
            maxlength={6}
            bind:value={pin}
            oninput={(e) => (pin = e.currentTarget.value.replace(/\D/g, ''))}
            class="h-12 text-lg tracking-[0.4em]"
          />
          {#if error}<Field.Error message={error} />{/if}
        </Field.Root>
        <Keypad
          label="PIN"
          pin
          onKey={(k) => {
            if (k === 'back') pin = pin.slice(0, -1);
            else if (k !== '00' && pin.length < 6) pin += k;
          }}
        />
        <Button type="submit" size="touch" block loading={busy}>Unlock</Button>
      </form>
      {#if (appLock.status?.remaining ?? 5) < 5}
        <Alert tone="warning">
          After 5 wrong PINs in a row this device signs out, and you sign in again with your
          password.
        </Alert>
      {/if}
      <Button variant="link" class="self-start px-0" onclick={signOut} disabled={busy}>
        Sign in as someone else
      </Button>
    </section>
  </main>
</div>
