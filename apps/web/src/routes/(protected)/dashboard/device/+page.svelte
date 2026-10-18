<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    APP_MODE_LABELS,
    DEVICE_MODES,
    type AppMode,
    type DeviceMode,
  } from '@ocopus/domain/browser';
  import { Alert, Button, Field, Icon, StatusBadge, Switch, toast } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { isKioskMode, lockSummary } from '$lib/device/kiosk';
  import { kioskState } from '$lib/device/kiosk.svelte';
  import KioskExitDialog from '$lib/device/KioskExitDialog.svelte';
  import { personalModes } from '$lib/device/mode';
  import ModePicker from '$lib/device/ModePicker.svelte';
  import { setSharedMode } from '$lib/device/pairing';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { detectRuntime } from '@ocopus/client-core';
  import DesktopSettings from '$lib/device/DesktopSettings.svelte';
  import { appLock } from '$lib/device/app-lock.svelte';
  import { devicePinsAvailable } from '$lib/offline/pin-bridge';
  import SavedDataSection from '$lib/device/SavedDataSection.svelte';
  import LanguagePicker from '$lib/i18n/LanguagePicker.svelte';
  import { publicEnv } from '$lib/env';
  import { IS_SPA } from '$lib/platform';
  import { devicePrinting } from '$lib/print/device-printing.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * Account › This device (NAT-04): a shared device's business and mode (the
   * mode is saved on its device row, so Settings › Devices shows it too), or
   * a personal phone's mode (kept on the phone). A mode changes only where
   * the app opens and what the bottom nav puts first.
   *
   * Kiosk (NAT-06), on a till or kitchen screen in the app: keep awake, pin
   * or lock to the app, start on boot. Leaving needs a manager's PIN, and so
   * does changing what it opens as while it's locked (a waiter phone has no
   * kiosk, so switching would otherwise be a way out).
   */
  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  devicePrinting.load();
  const printerCount = $derived(devicePrinting.config.printers.length);
  $effect.pre(() => {
    if (data.app) deviceProfile.load(data.user.id);
  });
  const shared = $derived(deviceProfile.shared);
  const modes = $derived<readonly AppMode[]>(shared ? DEVICE_MODES : personalModes(data.roles));
  const current = $derived<AppMode | null>(shared?.mode ?? deviceProfile.personal?.mode ?? null);
  let saving = $state(false);
  let error = $state<string | null>(null);

  // The Windows desktop app (TAURI-04): device PIN, start-up, updates.
  const desktop = IS_SPA && detectRuntime() === 'tauri';
  const kioskMode = $derived(isKioskMode(shared?.mode) && kioskState.available);
  const kiosk = $derived(kioskState.status);
  const summary = $derived(
    lockSummary(kiosk?.lockTaskMode ?? 'none', kiosk?.deviceOwner ?? false, desktop),
  );
  const platformName = desktop ? 'Windows' : 'Android';
  const modeLocked = $derived(!!shared && kioskState.holdsApp);
  // The person may have unpinned with Android's gesture since: look again.
  // A failed native read keeps the last known state (the plugin is local;
  // there's nothing to retry against), so it isn't surfaced.
  onMount(() => void kioskState.refresh().catch(() => undefined));
  // Device PINs (OFF-02c): each person's own, in both apps.
  const pins = $derived(data.app && devicePinsAvailable());
  onMount(() => {
    if (pins) void appLock.refresh().catch(() => undefined);
  });
  const myPin = $derived(appLock.status?.users.find((u) => u.userId === data.user.id) ?? null);
  let exitOpen = $state(false);
  let kioskBusy = $state(false);
  let kioskError = $state<string | null>(null);

  async function kioskAction(run: () => Promise<void>, failure: string) {
    kioskBusy = true;
    kioskError = null;
    try {
      await run();
    } catch {
      kioskError = failure;
    } finally {
      kioskBusy = false;
    }
  }

  const lockNow = () =>
    kioskAction(() => kioskState.enable(), `${platformName} didn’t lock the app. Try again.`);

  async function released(approverName: string) {
    await kioskAction(async () => {
      await kioskState.release();
      toast.success(`Unlocked by ${approverName}`);
    }, `Approved, but ${platformName} didn’t unlock the app. Try again.`);
  }

  function bootStart(on: boolean) {
    void kioskAction(() => kioskState.setBootStart(on), 'Couldn’t save that. Try again.');
  }

  async function choose(mode: AppMode) {
    if (mode === current || saving) return;
    error = null;
    if (!shared) {
      deviceProfile.setPersonal(data.user.id, { mode });
      toast.success(`Opens as ${APP_MODE_LABELS[mode]} from now on`);
      return;
    }
    saving = true;
    try {
      await setSharedMode(mode as DeviceMode);
      toast.success(`Opens as ${APP_MODE_LABELS[mode]} from now on`);
    } catch {
      error = "Couldn't save that. Check the connection and try again.";
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>This device · {appName}</title></svelte:head>

<PageHeader
  title="This device"
  lead={desktop
    ? `What this computer is, and the screen ${appName} opens on.`
    : `What this phone or tablet is, and the screen ${appName} opens on.`}
/>

{#if !data.app}
  <StateNotice
    icon="device-phone"
    title="Device modes are part of the {appName} app"
    body="On a till, kitchen screen or waiter phone, install the app: it opens straight on the till, the kitchen display or the floor."
  />
{:else}
  <SettingsSection id="device-kind" title="What it is">
    {#if shared}
      <div class="flex items-start gap-3">
        <Icon name="device-tablet" class="mt-0.5 shrink-0 text-muted-foreground" />
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">
            “{shared.name}”, a shared device of {shared.business.name}
          </p>
          <p class="text-sm text-pretty text-muted-foreground">
            Anyone on the team signs in here with their own account. To unpair it, a manager removes
            it in
            <a
              href="{tenantBase(shared.business.type, shared.business.slug)}/settings/devices"
              class="font-medium text-primary underline-offset-4 hover:underline"
              >Settings › Devices</a
            >.
          </p>
        </div>
      </div>
    {:else}
      <div class="flex items-start gap-3">
        <Icon
          name={desktop ? 'monitor' : 'device-phone'}
          class="mt-0.5 shrink-0 text-muted-foreground"
        />
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">
            {desktop ? 'Your own computer' : 'Your own phone'}
          </p>
          <p class="text-sm text-pretty text-muted-foreground">
            It signs in as you and opens any of your businesses. A till, kitchen screen or waiter
            phone the whole team uses should be paired instead.
          </p>
        </div>
      </div>
      <Button href="/pair" variant="outline" class="self-start">Pair as a shared device</Button>
    {/if}
  </SettingsSection>

  <SettingsSection
    id="device-mode"
    title="Opens as"
    description={shared
      ? 'For everyone who signs in here. Each person can still do only what their role allows.'
      : 'Where the app opens on this phone. Everything your role allows stays in the menu.'}
  >
    <ModePicker
      {modes}
      value={current}
      onValueChange={choose}
      disabled={saving || modeLocked}
      aria-labelledby="device-mode-title"
    />
    {#if modeLocked}
      <p class="text-sm text-muted-foreground">
        Locked to the app. A manager leaves kiosk below before this can change.
      </p>
    {/if}
    {#if error}<Alert tone="destructive">{error}</Alert>{/if}
  </SettingsSection>

  {#if pins}
    <SettingsSection
      id="device-pin"
      title="Your PIN"
      description={shared
        ? 'Unlocks the app here for you, also when the internet is down. Each person sets their own.'
        : 'Locks the app on this device when you step away. It never leaves the device.'}
    >
      {#snippet aside()}
        {#if myPin}<StatusBadge tone="success" label="Set" />{/if}
      {/snippet}
      <div class="flex items-start gap-3">
        <Icon name="lock" class="mt-0.5 shrink-0 text-muted-foreground" />
        <p class="text-sm text-pretty text-muted-foreground">
          {myPin
            ? `${appName} opens locked after a restart. Five wrong PINs lock it for 15 minutes.`
            : 'No PIN yet: anyone at this device can use your sign-in while it’s open.'}
        </p>
      </div>
      <Button href="/device/offline-pin" variant="outline" class="self-start">
        {myPin ? 'Manage PIN' : 'Set a PIN'}<Icon name="chevron-right" size={16} />
      </Button>
    </SettingsSection>
  {/if}

  <SettingsSection
    id="device-printers"
    title="Printers"
    description="Receipt and kitchen printers this device prints to directly, and the cash drawer."
  >
    <div class="flex items-start gap-3">
      <Icon name="printer" class="mt-0.5 shrink-0 text-muted-foreground" />
      <p class="text-sm text-pretty text-muted-foreground">
        {printerCount === 0
          ? 'None yet: tickets open the print dialog.'
          : printerCount === 1
            ? '1 printer set up.'
            : `${printerCount} printers set up.`}
      </p>
    </div>
    <Button href="/device/printers" variant="outline" class="self-start">
      {printerCount === 0 ? 'Set up printers' : 'Manage printers'}<Icon
        name="chevron-right"
        size={16}
      />
    </Button>
  </SettingsSection>

  {#if shared && kioskMode && kiosk}
    <SettingsSection
      id="device-kiosk"
      title="Kiosk"
      description="Keeps the screen on and everyone in {appName}. Only a manager’s PIN lets the device out."
    >
      <div class="flex items-start gap-3">
        <Icon
          name={kiosk.lockTaskMode === 'none' ? 'device-tablet' : 'lock'}
          class="mt-0.5 shrink-0 {kiosk.lockTaskMode === 'none'
            ? 'text-muted-foreground'
            : 'text-success'}"
        />
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">{summary.title}</p>
          <p class="text-sm text-pretty text-muted-foreground">{summary.body}</p>
          <p class="text-sm text-pretty text-muted-foreground">
            The screen stays on while {appName} is open.
          </p>
        </div>
      </div>
      <div class="flex flex-wrap gap-2">
        {#if kiosk.lockTaskMode === 'none'}
          <Button onclick={lockNow} loading={kioskBusy}>
            {kiosk.deviceOwner ? 'Lock to this app' : 'Pin to this app'}
          </Button>
        {/if}
        {#if kioskState.plan.lock || kiosk.lockTaskMode !== 'none'}
          <Button variant="outline" onclick={() => (exitOpen = true)} disabled={kioskBusy}>
            Leave kiosk
          </Button>
        {/if}
      </div>

      <Field.Root
        orientation="horizontal"
        disabled={kioskBusy}
        class="flex-nowrap items-start justify-between gap-6 border-t pt-5"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label>Open when the device starts</Field.Label>
          <Field.Description>
            {kiosk.deviceOwner || kiosk.canDrawOverlays
              ? `After a restart or power cut, ${appName} opens by itself.`
              : `After a restart, a notification opens ${appName}. To open it by itself, allow “Display over other apps” (see the guide).`}
          </Field.Description>
        </div>
        <Switch bind:checked={() => kiosk.bootStart, bootStart} class="mt-0.5" />
      </Field.Root>

      {#if kioskError}<Alert tone="destructive">{kioskError}</Alert>{/if}

      {#if !desktop}
        <Button href="/dashboard/device/dedicated" variant="link" class="-my-2 self-start px-0">
          Set up a dedicated device<Icon name="chevron-right" size={16} />
        </Button>
      {/if}
    </SettingsSection>

    <KioskExitDialog
      open={exitOpen}
      businessId={shared.business.id}
      onOpenChange={(o) => (exitOpen = o)}
      onApproved={released}
    />
  {/if}

  {#if desktop}
    <DesktopSettings showStartup={!(shared && kioskMode && kiosk)} />
  {/if}
{/if}

<!-- The UI language for everyone on this device (i18n-plan §3.2): in a browser and in the apps. -->
<SettingsSection
  id="device-language"
  title={m.device_language_title()}
  description={m.device_language_description()}
>
  <LanguagePicker variant="device" />
</SettingsSection>

<!-- The device read cache (read-layer-brief §4.9): in a browser and in the apps. -->
<SavedDataSection />
