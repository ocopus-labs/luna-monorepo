<script lang="ts">
  import type { KioskSettingsScreen } from '@ocopus/capacitor-device';
  import { Button, CopyButton, Icon, StatusBadge } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { kioskState } from '$lib/device/kiosk.svelte';
  import { publicEnv } from '$lib/env';

  /**
   * Account › This device › Set up a dedicated device (NAT-06, native-apps-
   * brief §4.6, D-N11): pinning, device-owner lock task for a terminal that
   * only runs the app, and keeping it alive (battery, start on boot).
   * Device-owner provisioning is documented here, never automated (MDM is
   * NAT-18). In the app it shows this device's own state and command; on the
   * web it reads as instructions.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const kiosk = $derived(kioskState.status);
  const ownerCommand = $derived(
    kiosk ? `adb shell dpm set-device-owner ${kiosk.adminComponent}` : null,
  );
  // A failed native read keeps the last known state; nothing to surface here.
  onMount(() => void kioskState.refresh().catch(() => undefined));

  let opening = $state<KioskSettingsScreen | null>(null);
  async function open(screen: KioskSettingsScreen) {
    opening = screen;
    try {
      await kioskState.openSettings(screen);
    } finally {
      opening = null;
    }
  }
</script>

<svelte:head><title>Set up a dedicated device · {appName}</title></svelte:head>

<a
  href="/dashboard/device"
  class="-mt-2 mb-4 inline-flex min-h-11 items-center gap-1.5 self-start rounded-md text-sm font-medium text-muted-foreground hover:text-foreground"
>
  <Icon name="arrow-left" size={16} />This device
</a>

<PageHeader
  title="Set up a dedicated device"
  lead="For a till or kitchen screen that only runs {appName}. Pinning is enough for most outlets; a dedicated device can't be taken out of the app at all."
/>

{#if kiosk?.lockTaskMode && kiosk.lockTaskMode !== 'none'}
  <p class="-mt-4 mb-8 max-w-prose text-sm text-pretty text-muted-foreground">
    This device is {kiosk.lockTaskMode === 'locked' ? 'locked' : 'pinned'} to {appName}, so Android
    won’t open its settings from here. Leave kiosk on This device first, then come back.
  </p>
{/if}

<SettingsSection
  id="guide-pin"
  title="Pin the app"
  description="Works on any Android tablet or phone, nothing to install."
>
  <ol class="ml-5 flex list-decimal flex-col gap-2 text-sm leading-6 text-muted-foreground">
    <li>
      Pair the device as a <span class="text-foreground">Kitchen screen</span> or
      <span class="text-foreground">Counter</span>. A kitchen screen pins itself; on a counter,
      choose <span class="text-foreground">Pin to this app</span> on This device.
    </li>
    <li>Android asks to pin the app. Choose <span class="text-foreground">Pin</span>.</li>
    <li>
      In Android’s settings, open <span class="text-foreground">Security › App pinning</span> and
      turn on <span class="text-foreground">Ask for PIN before unpinning</span>. Without it, anyone
      can unpin with Android’s own gesture.
    </li>
    <li>
      To leave, a manager signs in if nobody is, opens Account › This device and chooses
      <span class="text-foreground">Leave kiosk</span> with their till PIN.
    </li>
  </ol>
  {#if kiosk}
    <Button
      variant="outline"
      class="self-start"
      loading={opening === 'security'}
      onclick={() => open('security')}
    >
      Open security settings
    </Button>
  {/if}
</SettingsSection>

<SettingsSection
  id="guide-owner"
  title="Lock it completely"
  description="Make {appName} the device owner. Home, Recents and notifications stay off, and only a manager’s PIN lets anyone out."
>
  {#if kiosk}
    <div class="flex items-center gap-2">
      <span class="text-sm text-muted-foreground">This device:</span>
      <StatusBadge
        tone={kiosk.deviceOwner ? 'success' : 'neutral'}
        label={kiosk.deviceOwner ? `${appName} is the device owner` : 'Not set up'}
      />
    </div>
  {/if}
  <ol class="ml-5 flex list-decimal flex-col gap-2 text-sm leading-6 text-muted-foreground">
    <li>
      Use a device you can reset. Android allows a device owner only on a freshly reset device with
      no Google or other accounts added, so do this before signing in to anything on it.
    </li>
    <li>
      Install {appName}, then turn on
      <span class="text-foreground">Developer options › USB debugging</span> and connect the device to
      a computer with Android’s platform tools (adb).
    </li>
    <li>Run this on the computer:</li>
  </ol>
  {#if ownerCommand}
    <div class="flex flex-col gap-2">
      <pre
        class="overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-[0.8125rem] leading-5 text-foreground">{ownerCommand}</pre>
      <CopyButton
        value={ownerCommand}
        label="Copy command"
        size="sm"
        variant="outline"
        class="self-start"
      />
    </div>
  {:else}
    <p class="text-sm text-pretty text-muted-foreground">
      Open this guide in the app on that device to see its exact command. It is
      <span class="font-mono text-foreground">adb shell dpm set-device-owner</span> followed by the app’s
      device-admin component.
    </p>
  {/if}
  <ol
    start={4}
    class="ml-5 flex list-decimal flex-col gap-2 text-sm leading-6 text-muted-foreground"
  >
    <li>Open {appName}, pair the device and lock it on This device. Android won’t ask again.</li>
    <li>
      To give the device back to normal use, factory reset it. A device owner can’t be removed any
      other way.
    </li>
  </ol>
</SettingsSection>

<SettingsSection
  id="guide-awake"
  title="Keep it running"
  description="Android puts quiet apps to sleep, and some makers add their own limits on top."
>
  <ul class="flex flex-col divide-y text-sm">
    <li class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4 first:pt-0">
      <div class="flex max-w-prose min-w-0 flex-1 flex-col gap-0.5">
        <p class="font-medium text-foreground">Battery optimisation</p>
        <p class="text-pretty text-muted-foreground">
          Set {appName} to <span class="text-foreground">Don’t optimise</span> (or
          <span class="text-foreground">Unrestricted</span>), so orders keep arriving with the
          screen idle.
        </p>
      </div>
      {#if kiosk}
        <div class="flex items-center gap-3">
          <StatusBadge
            tone={kiosk.ignoringBatteryOptimizations ? 'success' : 'warning'}
            label={kiosk.ignoringBatteryOptimizations ? 'Not optimised' : 'Optimised'}
          />
          <Button
            variant="outline"
            size="sm"
            loading={opening === 'battery'}
            onclick={() => open('battery')}>Open</Button
          >
        </div>
      {/if}
    </li>
    <li class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
      <div class="flex max-w-prose min-w-0 flex-1 flex-col gap-0.5">
        <p class="font-medium text-foreground">Maker’s own app limits</p>
        <p class="text-pretty text-muted-foreground">
          On Xiaomi, Oppo, Vivo, Realme and Samsung, also allow <span class="text-foreground"
            >Autostart</span
          >
          and turn off <span class="text-foreground">Sleeping apps</span> or
          <span class="text-foreground">Battery saver</span> for {appName} in its app settings.
        </p>
      </div>
      {#if kiosk}
        <Button variant="outline" size="sm" loading={opening === 'app'} onclick={() => open('app')}
          >App settings</Button
        >
      {/if}
    </li>
    <li class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
      <div class="flex max-w-prose min-w-0 flex-1 flex-col gap-0.5">
        <p class="font-medium text-foreground">Open after a restart</p>
        <p class="text-pretty text-muted-foreground">
          Turn on <span class="text-foreground">Open when the device starts</span> on This device. A
          dedicated device opens {appName} by itself; on others, also allow
          <span class="text-foreground">Display over other apps</span>, or tap the notification
          after a restart.
        </p>
      </div>
      {#if kiosk && !kiosk.deviceOwner}
        <div class="flex items-center gap-3">
          <StatusBadge
            tone={kiosk.canDrawOverlays ? 'success' : 'neutral'}
            label={kiosk.canDrawOverlays ? 'Allowed' : 'Not allowed'}
          />
          <Button
            variant="outline"
            size="sm"
            loading={opening === 'overlay'}
            onclick={() => open('overlay')}>Open</Button
          >
        </div>
      {/if}
    </li>
  </ul>
</SettingsSection>
