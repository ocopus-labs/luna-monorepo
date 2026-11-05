<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    APP_MODE_LABELS,
    DEVICE_MODES,
    type AppMode,
    type DeviceMode,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Field,
    Icon,
    PageEmpty,
    PageHeader,
    SettingsGroup,
    StatusBadge,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { onMount } from 'svelte';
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
  import { tenantBase } from '$lib/tenant/paths';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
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
    kioskAction(
      () => kioskState.enable(),
      m.device_page_kiosk_lock_failed({ platform: platformName }),
    );

  async function released(approverName: string) {
    await kioskAction(
      async () => {
        await kioskState.release();
        toast.success(m.device_page_unlocked_by({ name: approverName }));
      },
      m.device_page_kiosk_release_failed({ platform: platformName }),
    );
  }

  function bootStart(on: boolean) {
    void kioskAction(() => kioskState.setBootStart(on), m.device_page_save_failed());
  }

  async function choose(mode: AppMode) {
    if (mode === current || saving) return;
    error = null;
    if (!shared) {
      deviceProfile.setPersonal(data.user.id, { mode });
      toast.success(m.device_page_opens_as_toast({ mode: APP_MODE_LABELS[mode] }));
      return;
    }
    saving = true;
    try {
      await setSharedMode(mode as DeviceMode);
      toast.success(m.device_page_opens_as_toast({ mode: APP_MODE_LABELS[mode] }));
    } catch {
      error = m.device_page_save_failed_connection();
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>{m.device_page_page_title({ app: appName })}</title></svelte:head>

<PageHeader
  class="pb-8 sm:pb-10"
  title={m.device_page_title()}
  description={desktop
    ? m.device_page_lead_desktop({ app: appName })
    : m.device_page_lead({ app: appName })}
/>

{#if !data.app}
  <PageEmpty
    kind="first-run"
    icon="device-phone"
    title={m.device_page_modes_app_only_title({ app: appName })}
    description={m.device_page_modes_app_only_body()}
  />
{:else}
  <SettingsGroup class="pb-8" id="device-kind" title={m.device_page_what_it_is()}>
    <div class="flex min-w-0 flex-col gap-5">
      {#if shared}
        <div class="flex items-start gap-3">
          <Icon name="device-tablet" class="mt-0.5 shrink-0 text-muted-foreground" />
          <div class="flex min-w-0 flex-col gap-0.5">
            <p class="text-sm font-medium text-foreground">
              {m.device_page_shared_name({ name: shared.name, business: shared.business.name })}
            </p>
            <p class="text-sm text-pretty text-muted-foreground">
              <RichText text={m.device_page_shared_body({ link: slot('link') })}
                >{#snippet part()}<a
                    href="{tenantBase(shared.business.type, shared.business.slug)}/settings/devices"
                    class="font-medium text-primary underline-offset-4 hover:underline"
                    >{m.device_page_settings_devices()}</a
                  >{/snippet}</RichText
              >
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
              {desktop ? m.device_page_own_computer() : m.device_page_own_phone()}
            </p>
            <p class="text-sm text-pretty text-muted-foreground">
              {m.device_page_own_body()}
            </p>
          </div>
        </div>
        <Button href="/pair" variant="outline" class="self-start"
          >{m.device_page_pair_shared()}</Button
        >
      {/if}
    </div>
  </SettingsGroup>

  <SettingsGroup
    class="pb-8"
    id="device-mode"
    title={m.device_page_opens_as()}
    description={shared ? m.device_page_opens_as_shared() : m.device_page_opens_as_personal()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <ModePicker
        {modes}
        value={current}
        onValueChange={choose}
        disabled={saving || modeLocked}
        aria-labelledby="device-mode-title"
      />
      {#if modeLocked}
        <p class="text-sm text-muted-foreground">
          {m.device_page_mode_locked()}
        </p>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
    </div>
  </SettingsGroup>

  {#if pins}
    <SettingsGroup
      class="pb-8"
      id="device-pin"
      title={m.device_pin_title()}
      description={shared ? m.device_page_pin_shared() : m.device_page_pin_personal()}
    >
      {#snippet aside()}
        {#if myPin}<StatusBadge tone="success" label={m.device_pin_set_badge()} />{/if}
      {/snippet}
      <div class="flex min-w-0 flex-col gap-5">
        <div class="flex items-start gap-3">
          <Icon name="lock" class="mt-0.5 shrink-0 text-muted-foreground" />
          <p class="text-sm text-pretty text-muted-foreground">
            {myPin ? m.device_page_pin_set_body({ app: appName }) : m.device_page_pin_none_body()}
          </p>
        </div>
        <Button href="/device/offline-pin" variant="outline" class="self-start">
          {myPin ? m.device_page_pin_manage() : m.device_page_pin_set_one()}<Icon
            name="chevron-right"
            size={16}
          />
        </Button>
      </div>
    </SettingsGroup>
  {/if}

  <SettingsGroup
    class="pb-8"
    id="device-printers"
    title={m.device_page_printers()}
    description={m.device_page_printers_description()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <div class="flex items-start gap-3">
        <Icon name="printer" class="mt-0.5 shrink-0 text-muted-foreground" />
        <p class="text-sm text-pretty text-muted-foreground">
          {printerCount === 0
            ? m.device_page_printers_none()
            : m.device_page_printers_count({ count: printerCount })}
        </p>
      </div>
      <Button href="/device/printers" variant="outline" class="self-start">
        {printerCount === 0 ? m.device_page_printers_setup() : m.device_page_printers_manage()}<Icon
          name="chevron-right"
          size={16}
        />
      </Button>
    </div>
  </SettingsGroup>

  {#if !desktop}
    <!-- Android app permissions, each asked only when first needed. -->
    <SettingsGroup
      class="pb-8"
      id="device-permissions"
      title={m.device_perm_page_title()}
      description={m.device_perm_group_description()}
    >
      <Button href="/dashboard/device/permissions" variant="outline" class="self-start">
        {m.device_perm_review()}<Icon name="chevron-right" size={16} />
      </Button>
    </SettingsGroup>
  {/if}

  {#if shared && kioskMode && kiosk}
    <SettingsGroup
      class="pb-8"
      id="device-kiosk"
      title={m.device_page_kiosk()}
      description={m.device_page_kiosk_description({ app: appName })}
    >
      <div class="flex min-w-0 flex-col gap-5">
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
              {m.device_page_kiosk_screen_on({ app: appName })}
            </p>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          {#if kiosk.lockTaskMode === 'none'}
            <Button onclick={lockNow} loading={kioskBusy}>
              {kiosk.deviceOwner ? m.device_page_lock_to_app() : m.device_page_pin_to_app()}
            </Button>
          {/if}
          {#if kioskState.plan.lock || kiosk.lockTaskMode !== 'none'}
            <Button variant="outline" onclick={() => (exitOpen = true)} disabled={kioskBusy}>
              {m.device_kiosk_leave_title()}
            </Button>
          {/if}
        </div>

        <Field.Root
          orientation="horizontal"
          disabled={kioskBusy}
          class="flex-nowrap items-start justify-between gap-6 border-t pt-5"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.device_page_boot_label()}</Field.Label>
            <Field.Description>
              {kiosk.deviceOwner || kiosk.canDrawOverlays
                ? m.device_page_boot_auto({ app: appName })
                : m.device_page_boot_notification({ app: appName })}
            </Field.Description>
          </div>
          <Switch bind:checked={() => kiosk.bootStart, bootStart} class="mt-0.5" />
        </Field.Root>

        {#if kioskError}<Alert tone="destructive">{kioskError}</Alert>{/if}

        {#if !desktop}
          <Button href="/dashboard/device/dedicated" variant="link" class="-my-2 self-start px-0">
            {m.device_page_dedicated_link()}<Icon name="chevron-right" size={16} />
          </Button>
        {/if}
      </div>
    </SettingsGroup>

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
<SettingsGroup
  class="pb-8"
  id="device-language"
  title={m.device_language_title()}
  description={m.device_language_description()}
>
  <div class="flex min-w-0 flex-col gap-5">
    <LanguagePicker variant="device" />
  </div>
</SettingsGroup>

<!-- The device read cache (read-layer-brief §4.9): in a browser and in the apps. -->
<SavedDataSection />
