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
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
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
  /** The code's shape, not words: the same in every language. */
  const CODE_EXAMPLE = 'ABCD-EFGH';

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
      error = m.device_pair_code_shape();
      return;
    }
    busy = true;
    try {
      paired = await pairThisDevice(code);
      mode = paired.mode;
    } catch (failure) {
      error =
        failure instanceof PairError ? failure.message : m.device_pair_failed();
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
      saveError = m.device_pair_save_failed();
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>{m.device_pair_page_title({ app: appName })}</title></svelte:head>

<AppFrame class="px-6 py-6 sm:px-10 sm:py-8">
  <Brand name={appName} />
  <main class="flex flex-1 items-start justify-center pt-10 pb-6 sm:items-center sm:pt-0">
    <section aria-labelledby="pair-title" class="flex w-full max-w-md flex-col gap-6">
      {#if paired}
        <Alert tone="success"
          >{m.device_pair_paired({ business: paired.business.name, name: paired.name })}</Alert
        >
        <div class="flex flex-col gap-2">
          <h1
            id="pair-title"
            class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-balance text-foreground"
          >
            {m.device_pair_what_for()}
          </h1>
          <p id="pair-mode-lead" class="text-sm leading-6 text-pretty text-muted-foreground">
            {m.device_pair_mode_lead()}
          </p>
        </div>
        <ModePicker
          modes={DEVICE_MODES}
          value={mode}
          onValueChange={(next: AppMode) => (mode = next as DeviceMode)}
          disabled={saving}
          aria-labelledby="pair-title"
          aria-describedby="pair-mode-lead"
        />
        {#if saveError}<Alert tone="destructive">{saveError}</Alert>{/if}
        <Button size="lg" block loading={saving} onclick={finish}
          >{m.device_pair_continue()}</Button
        >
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
            {m.device_pair_in_app_title({ app: appName })}
          </h1>
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            <RichText text={m.device_pair_in_app_body({ app: appName, action: slot('action') })}
              >{#snippet part()}<span class="font-medium text-foreground"
                  >{m.device_pair_with_code()}</span
                >{/snippet}</RichText
            >
          </p>
        </div>
        <Button href="/login" variant="outline" size="lg" block>{m.device_pair_go_sign_in()}</Button>
      {:else}
        <div class="flex flex-col gap-2">
          <h1
            id="pair-title"
            class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground"
          >
            {m.device_pair_title()}
          </h1>
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            {m.device_pair_lead()}
          </p>
        </div>
        {#if signedIn}
          <Alert tone="info" title={m.device_pair_signed_in_title()}>
            {m.device_pair_signed_in_body()}
          </Alert>
        {/if}
        <form class="flex flex-col gap-5" onsubmit={pair} novalidate>
          <Field.Root invalid={!!error}>
            <Field.Label>{m.device_pair_code_label()}</Field.Label>
            <Input
              value={code}
              oninput={(e) => (code = display((e.currentTarget as HTMLInputElement).value))}
              name="pairing-code"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              enterkeyhint="go"
              placeholder={CODE_EXAMPLE}
              class="h-14 text-center font-mono text-2xl tracking-[0.2em] uppercase placeholder:tracking-[0.2em]"
            />
            <Field.Error message={error} />
          </Field.Root>
          <Button type="submit" size="lg" block loading={busy}>
            {busy ? m.device_pair_pairing() : m.device_pair_submit()}
          </Button>
        </form>
        <a
          href="/login"
          class="-my-2 inline-flex min-h-11 items-center self-start rounded-md text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          <Icon name="arrow-left" size={16} class="mr-1.5" />{m.auth_back_to_sign_in()}

        </a>
      {/if}
    </section>
  </main>
</AppFrame>
