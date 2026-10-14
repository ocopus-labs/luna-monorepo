<script lang="ts">
  import {
    DEVICE_MODES,
    PAIRING_CODE_LENGTH,
    normalizePairingCode,
    pairingCodeFromText,
    type AppMode,
    type DeviceMode,
  } from '@ocopus/domain/browser';
  import { Alert, Button, Field, Icon, Input } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ModePicker from '$lib/device/ModePicker.svelte';
  import { PairError, canPairHere, pairThisDevice, setSharedMode } from '$lib/device/pairing';
  import type { SharedDeviceProfile } from '$lib/device/profile.svelte';
  import { publicEnv } from '$lib/env';
  import { bearerTransport } from '$lib/session/transport';
  import AppFrame from '$lib/shell/AppFrame.svelte';
  import Brand from '$lib/shell/Brand.svelte';

  /**
   * The device side of pairing (TAURI-03 §5.1, native-apps-brief §4.3,
   * NAT-04). A manager makes a code in Settings › Devices; it's typed here
   * (or arrives in a `/pair/ABCD-EFGH` link). Then: what is this device for,
   * preselected with the manager's choice, then sign-in. Only the app pairs:
   * the web app has no device key, so it says where to go instead.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const supported = canPairHere();

  /**
   * `abcdefgh` / `ABCD EFGH` → `ABCD-EFGH` while typing. A pasted or scanned
   * pairing link (`https://…/pair/ABCD-EFGH`, what the Settings › Devices QR
   * encodes) gives its code; a link without one gives nothing.
   */
  function display(raw: string): string {
    const link = /\/pair\/|:\/\//i.test(raw);
    const chars = (link ? (pairingCodeFromText(raw) ?? '') : raw.toUpperCase())
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, PAIRING_CODE_LENGTH);
    return chars.length > 4 ? `${chars.slice(0, 4)}-${chars.slice(4)}` : chars;
  }

  let code = $state(display(page.params.code ?? ''));
  let error = $state<string | null>(null);
  let busy = $state(false);
  let signedIn = $state(false);
  let paired = $state<SharedDeviceProfile | null>(null);
  let mode = $state<DeviceMode>('counter');
  let saving = $state(false);
  let saveError = $state<string | null>(null);

  onMount(() => {
    void bearerTransport()
      ?.hasSession()
      .then((v) => (signedIn = v));
  });

  async function pair(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    error = null;
    if (!normalizePairingCode(code)) {
      error = 'A code has 8 letters and numbers, like ABCD-EFGH.';
      return;
    }
    busy = true;
    try {
      paired = await pairThisDevice(code);
      mode = paired.mode;
    } catch (failure) {
      error =
        failure instanceof PairError ? failure.message : "Couldn't pair this device. Try again.";
    } finally {
      busy = false;
    }
  }

  async function finish() {
    if (!paired) return;
    saving = true;
    saveError = null;
    try {
      if (mode !== paired.mode) await setSharedMode(mode);
      await goto('/login?returnTo=%2Fstart', { replaceState: true });
    } catch {
      saveError = "Couldn't save that. Try again, or continue and change it later.";
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>Pair this device · {appName}</title></svelte:head>

<AppFrame class="px-6 py-6 sm:px-10 sm:py-8">
  <Brand name={appName} />
  <main class="flex flex-1 items-start justify-center pt-10 pb-6 sm:items-center sm:pt-0">
    <section aria-labelledby="pair-title" class="flex w-full max-w-md flex-col gap-6">
      {#if paired}
        <Alert tone="success">Paired to {paired.business.name} as “{paired.name}”.</Alert>
        <div class="flex flex-col gap-2">
          <h1
            id="pair-title"
            class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-balance text-foreground"
          >
            What is this device for?
          </h1>
          <p id="pair-mode-lead" class="text-sm leading-6 text-pretty text-muted-foreground">
            It opens on this screen for everyone who signs in here. What each person can do still
            depends on their own role.
          </p>
        </div>
        <ModePicker
          modes={DEVICE_MODES}
          value={mode}
          onValueChange={(m: AppMode) => (mode = m as DeviceMode)}
          disabled={saving}
          aria-labelledby="pair-title"
          aria-describedby="pair-mode-lead"
        />
        {#if saveError}<Alert tone="destructive">{saveError}</Alert>{/if}
        <Button size="lg" block loading={saving} onclick={finish}>Continue to sign in</Button>
      {:else if !supported}
        <div class="flex flex-col gap-3">
          <span
            class="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground"
            aria-hidden="true"
          >
            <Icon name="device-tablet" size={24} variant="duotone" />
          </span>
          <h1
            id="pair-title"
            class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground"
          >
            Pair in the {appName} app
          </h1>
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            Pairing turns a till, kitchen screen or waiter phone into one of your business’s
            devices. Install the {appName} app on that device, open it and choose
            <span class="font-medium text-foreground">Pair with a code</span>.
          </p>
        </div>
        <Button href="/login" variant="outline" size="lg" block>Go to sign in</Button>
      {:else}
        <div class="flex flex-col gap-2">
          <h1
            id="pair-title"
            class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground"
          >
            Pair this device
          </h1>
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            A manager gets a code in Settings › Devices › Pair a device. Type it, or paste the
            pairing link. It works once, for 10 minutes.
          </p>
        </div>
        {#if signedIn}
          <Alert tone="info" title="You’re signed in on this device">
            Pairing signs you out first. Then anyone on the team signs in here with their own
            account.
          </Alert>
        {/if}
        <form class="flex flex-col gap-5" onsubmit={pair} novalidate>
          <Field.Root invalid={!!error}>
            <Field.Label>Pairing code</Field.Label>
            <Input
              value={code}
              oninput={(e) => (code = display((e.currentTarget as HTMLInputElement).value))}
              name="pairing-code"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              enterkeyhint="go"
              placeholder="ABCD-EFGH"
              class="h-14 text-center font-mono text-2xl tracking-[0.2em] uppercase placeholder:tracking-[0.2em]"
            />
            <Field.Error message={error} />
          </Field.Root>
          <Button type="submit" size="lg" block loading={busy}>
            {busy ? 'Pairing…' : 'Pair'}
          </Button>
        </form>
        <a
          href="/login"
          class="-my-2 inline-flex min-h-11 items-center self-start rounded-md text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          <Icon name="arrow-left" size={16} class="mr-1.5" />Back to sign in
        </a>
      {/if}
    </section>
  </main>
</AppFrame>
