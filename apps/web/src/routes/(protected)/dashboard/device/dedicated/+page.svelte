<script lang="ts">
  import type { KioskSettingsScreen } from '@ocopus/capacitor-device';
  import { Button, CopyButton, Icon, PageHeader, SettingsGroup, StatusBadge } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { kioskState } from '$lib/device/kiosk.svelte';
  import { publicEnv } from '$lib/env';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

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
  /** A shell command: the same in every language. */
  const OWNER_COMMAND = 'adb shell dpm set-device-owner';
  const ownerCommand = $derived(kiosk ? `${OWNER_COMMAND} ${kiosk.adminComponent}` : null);
  /** Words emphasised inside the guide's sentences, by slot name (called at render time). */
  const TERMS: Record<string, () => string> = {
    kitchen: m.device_dedicated_term_kitchen,
    counter: m.device_dedicated_term_counter,
    pin: m.device_page_pin_to_app,
    android_pin: m.device_dedicated_term_android_pin,
    app_pinning: m.device_dedicated_term_app_pinning,
    ask_pin: m.device_dedicated_term_ask_pin,
    leave: m.device_kiosk_leave_title,
    usb: m.device_dedicated_term_usb,
    dont_optimise: m.device_dedicated_term_dont_optimise,
    unrestricted: m.device_dedicated_term_unrestricted,
    autostart: m.device_dedicated_term_autostart,
    sleeping: m.device_dedicated_term_sleeping,
    saver: m.device_dedicated_term_saver,
    boot: m.device_page_boot_label,
    overlay: m.device_dedicated_term_overlay,
  };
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
  let ownerSteps = $state(false);
</script>

<svelte:head><title>{m.device_dedicated_page_title({ app: appName })}</title></svelte:head>

<!-- An emphasised term inside a guide sentence: an app or Android setting name. -->
{#snippet term(name: string)}<span class="text-foreground">{TERMS[name]?.()}</span>{/snippet}

<PageHeader
  class="pb-8 sm:pb-10"
  back={{ href: '/dashboard/device', label: m.device_page_title() }}
    title={m.device_page_dedicated_link()}
  description={m.device_dedicated_lead({ app: appName })}
/>

{#if kiosk?.lockTaskMode && kiosk.lockTaskMode !== 'none'}
  <p class="-mt-4 mb-8 max-w-prose text-sm text-pretty text-muted-foreground">
    {kiosk.lockTaskMode === 'locked'
      ? m.device_dedicated_locked_note({ app: appName })
      : m.device_dedicated_pinned_note({ app: appName })}
  </p>
{/if}

<SettingsGroup
  class="pb-8"
  id="guide-pin"
  title={m.device_dedicated_pin_title()}
  description={m.device_dedicated_pin_description()}
>
  <div class="flex min-w-0 flex-col gap-5">
    <ol class="ml-5 flex list-decimal flex-col gap-2 text-sm leading-6 text-muted-foreground">
      <li>
        <RichText
          text={m.device_dedicated_pin_step1({
            kitchen: slot('kitchen'),
            counter: slot('counter'),
            pin: slot('pin'),
          })}
          part={term}
        />
      </li>
      <li>
        <RichText text={m.device_dedicated_pin_step2({ pin: slot('android_pin') })} part={term} />
      </li>
      <li>
        <RichText
          text={m.device_dedicated_pin_step3({
            pinning: slot('app_pinning'),
            ask: slot('ask_pin'),
          })}
          part={term}
        />
      </li>
      <li>
        <RichText text={m.device_dedicated_pin_step4({ leave: slot('leave') })} part={term} />
      </li>
    </ol>
    {#if kiosk}
      <Button
        variant="outline"
        class="self-start"
        loading={opening === 'security'}
        onclick={() => open('security')}
      >
        {m.device_dedicated_open_security()}
      </Button>
    {/if}
  </div>
</SettingsGroup>

<SettingsGroup
  class="pb-8"
  id="guide-owner"
  title={m.device_dedicated_owner_title()}
  description={m.device_dedicated_owner_description({ app: appName })}
>
  <div class="flex min-w-0 flex-col gap-5">
    {#if kiosk}
      <div class="flex items-center gap-2">
        <span class="text-sm text-muted-foreground">{m.device_dedicated_this_device()}</span>
        <StatusBadge
          tone={kiosk.deviceOwner ? 'success' : 'neutral'}
          label={kiosk.deviceOwner
            ? m.device_dedicated_is_owner({ app: appName })
            : m.device_dedicated_not_set_up()}
        />
      </div>
    {/if}
    <!-- UI-4h: the computer steps (adb) are for whoever sets the device up,
         not for staff: folded until asked for. -->
    <Button
      variant="outline"
      class="self-start"
      aria-expanded={ownerSteps}
      aria-controls="owner-steps"
      onclick={() => (ownerSteps = !ownerSteps)}
    >
      <Icon name={ownerSteps ? 'arrow-up' : 'arrow-down'} size={16} />
      {ownerSteps ? m.device_dedicated_hide_steps() : m.device_dedicated_show_steps()}
    </Button>
    {#if ownerSteps}
      <div id="owner-steps" class="flex min-w-0 flex-col gap-5">
    <ol class="ml-5 flex list-decimal flex-col gap-2 text-sm leading-6 text-muted-foreground">
      <li>{m.device_dedicated_owner_step1()}</li>
      <li>
        <RichText
          text={m.device_dedicated_owner_step2({ app: appName, usb: slot('usb') })}
          part={term}
        />
      </li>
      <li>{m.device_dedicated_owner_step3()}</li>
    </ol>
    {#if ownerCommand}
      <div class="flex flex-col gap-2">
        <pre
          class="overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-[0.8125rem] leading-5 text-foreground">{ownerCommand}</pre>
        <CopyButton
          value={ownerCommand}
          label={m.device_dedicated_copy_command()}
          size="sm"
          variant="outline"
          class="self-start"
        />
      </div>
    {:else}
      <p class="text-sm text-pretty text-muted-foreground">
        <RichText text={m.device_dedicated_command_web({ command: slot('command') })}
          >{#snippet part()}<span class="font-mono text-foreground">{OWNER_COMMAND}</span
            >{/snippet}</RichText
        >
      </p>
    {/if}
    <ol
      start={4}
      class="ml-5 flex list-decimal flex-col gap-2 text-sm leading-6 text-muted-foreground"
    >
      <li>{m.device_dedicated_owner_step4({ app: appName })}</li>
      <li>{m.device_dedicated_owner_step5()}</li>
    </ol>
      </div>
    {/if}
  </div>
</SettingsGroup>

<SettingsGroup
  class="pb-8"
  id="guide-awake"
  title={m.device_dedicated_awake_title()}
  description={m.device_dedicated_awake_description()}
>
  <div class="flex min-w-0 flex-col gap-5">
    <ul class="flex flex-col divide-y text-sm">
      <li class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4 first:pt-0">
        <div class="flex max-w-prose min-w-0 flex-1 flex-col gap-0.5">
          <p class="font-medium text-foreground">{m.device_dedicated_battery_title()}</p>
          <p class="text-pretty text-muted-foreground">
            <RichText
              text={m.device_dedicated_battery_body({
                app: appName,
                dont: slot('dont_optimise'),
                unrestricted: slot('unrestricted'),
              })}
              part={term}
            />
          </p>
        </div>
        {#if kiosk}
          <div class="flex items-center gap-3">
            <StatusBadge
              tone={kiosk.ignoringBatteryOptimizations ? 'success' : 'warning'}
              label={kiosk.ignoringBatteryOptimizations
                ? m.device_dedicated_not_optimised()
                : m.device_dedicated_optimised()}
            />
            <Button
              variant="outline"
              size="sm"
              loading={opening === 'battery'}
              onclick={() => open('battery')}>{m.common_open()}</Button
            >
          </div>
        {/if}
      </li>
      <li class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
        <div class="flex max-w-prose min-w-0 flex-1 flex-col gap-0.5">
          <p class="font-medium text-foreground">{m.device_dedicated_maker_title()}</p>
          <p class="text-pretty text-muted-foreground">
            <RichText
              text={m.device_dedicated_maker_body({
                app: appName,
                autostart: slot('autostart'),
                sleeping: slot('sleeping'),
                saver: slot('saver'),
              })}
              part={term}
            />
          </p>
        </div>
        {#if kiosk}
          <Button
            variant="outline"
            size="sm"
            loading={opening === 'app'}
            onclick={() => open('app')}>{m.device_dedicated_app_settings()}</Button
          >
        {/if}
      </li>
      <li class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
        <div class="flex max-w-prose min-w-0 flex-1 flex-col gap-0.5">
          <p class="font-medium text-foreground">{m.device_dedicated_restart_title()}</p>
          <p class="text-pretty text-muted-foreground">
            <RichText
              text={m.device_dedicated_restart_body({
                app: appName,
                boot: slot('boot'),
                overlay: slot('overlay'),
              })}
              part={term}
            />
          </p>
        </div>
        {#if kiosk && !kiosk.deviceOwner}
          <div class="flex items-center gap-3">
            <StatusBadge
              tone={kiosk.canDrawOverlays ? 'success' : 'neutral'}
              label={kiosk.canDrawOverlays
                ? m.device_dedicated_allowed()
                : m.device_dedicated_not_allowed()}
            />
            <Button
              variant="outline"
              size="sm"
              loading={opening === 'overlay'}
              onclick={() => open('overlay')}>{m.common_open()}</Button
            >
          </div>
        {/if}
      </li>
    </ul>
  </div>
</SettingsGroup>
