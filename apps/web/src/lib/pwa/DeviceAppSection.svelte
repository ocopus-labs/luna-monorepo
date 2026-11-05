<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    deletePushSubscription,
    fetchBusinesses,
    fetchPushSubscriptions,
    formatDate,
    formatRelative,
    pushKeys,
    queryKeys,
    toPresentedError,
    type PushDevice,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ConfirmDialog,
    ErrorState,
    Icon,
    IconButton,
    Popover,
    SettingsGroup,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { onMount, untrack } from 'svelte';
  import { publicEnv } from '$lib/env';
  import { IS_SPA } from '$lib/platform';
  import { browserStaffClient } from '$lib/session/staff';
  import DevicePushBusiness from './DevicePushBusiness.svelte';
  import NotificationChannels from '$lib/native/NotificationChannels.svelte';
  import { createDeviceAlerts, lastAlertsBusiness } from './device-alerts.svelte';
  import { currentInstallAction, startInstall } from './install.svelte';
  import { installInstructions } from './platform';
  import { deniedHint } from './push-device';
  import { pwa } from './pwa.svelte';

  /**
   * Account › Notifications › "This device" (pwa-brief §5.1, §6.8; PWA-10,
   * PUSH-08): the App row, then "Order alerts on this device" with its
   * per-business toggles and quiet hours, then the account's other devices.
   * Alerts are opt-in from a tap; this screen never prompts on load.
   */
  interface Props {
    userId: string;
  }
  let { userId }: Props = $props();

  const appName = publicEnv().PUBLIC_APP_NAME;
  const action = $derived(currentInstallAction());
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  // The page is the signed-in user's own; a different user is a new page load.
  const alerts = untrack(() => createDeviceAlerts(userId));
  const native = alerts.channel === 'fcm';

  onMount(() => {
    void alerts.load();
  });

  const pushVisible = $derived(alerts.status !== 'hidden');
  const devices = createQuery(() => ({
    queryKey: pushKeys.devices(),
    queryFn: () => fetchPushSubscriptions(client),
    enabled: alerts.status !== 'hidden' && alerts.status !== 'loading',
    staleTime: 0,
  }));
  const businesses = createQuery(() => ({
    queryKey: queryKeys.account.businesses(),
    queryFn: () => fetchBusinesses(client),
    enabled: alerts.status === 'subscribed',
  }));

  const thisDevice = $derived(devices.data?.find((d) => d.id === alerts.subscriptionId) ?? null);
  const otherDevices = $derived(devices.data?.filter((d) => d.id !== alerts.subscriptionId) ?? []);

  // Removed from another device: this browser shows as off too. Only a list
  // fetched after this browser registered counts (not the one from before
  // "Turn on").
  let registeredAt = 0;
  $effect(() => {
    if (
      alerts.status === 'subscribed' &&
      devices.isSuccess &&
      !devices.isFetching &&
      devices.dataUpdatedAt > registeredAt &&
      !thisDevice
    ) {
      void alerts.forgetRemoved();
    }
  });

  /** Active businesses, the one last opened first (§6.8). */
  const ordered = $derived.by(() => {
    const list = (businesses.data ?? []).filter((b) => b.status === 'active');
    const first = lastAlertsBusiness();
    return [...list].sort((a, b) => Number(b.id === first) - Number(a.id === first));
  });

  const refreshDevices = () => queryClient.invalidateQueries({ queryKey: pushKeys.devices() });

  async function turnOn() {
    // Turn on the business last opened, or the only one (§6.7 step 5).
    const list = businesses.data ?? (await fetchBusinesses(client).catch(() => []));
    const active = list.filter((b) => b.status === 'active');
    const current = lastAlertsBusiness();
    const target =
      current && active.some((b) => b.id === current)
        ? current
        : active.length === 1
          ? active[0]!.id
          : null;
    registeredAt = Date.now();
    await alerts.turnOn(target);
    if (alerts.status === 'subscribed') {
      toast.success(m.pwa_alerts_on_toast());
      await refreshDevices();
    }
  }

  /** Android app: alerts refused for good can only be turned on in Android settings. */
  function openSystemSettings() {
    void import('$lib/native/luna-shell')
      .then((shell) => shell.openNotificationSettings())
      .catch(() => undefined);
  }

  let testing = $state(false);
  async function sendTest() {
    testing = true;
    try {
      await alerts.sendTest();
      toast.success(m.pwa_test_sent(), { description: m.pwa_test_sent_body() });
    } catch (error) {
      toast.error(m.pwa_test_failed(), { description: toPresentedError(error).message });
    } finally {
      testing = false;
    }
  }

  let turningOff = $state(false);
  async function turnOff() {
    turningOff = true;
    try {
      await alerts.turnOff();
      toast.success(m.pwa_alerts_off_toast());
      await refreshDevices();
    } catch (error) {
      toast.error(m.pwa_turn_off_failed(), { description: toPresentedError(error).message });
    } finally {
      turningOff = false;
    }
  }

  let removing = $state<PushDevice | null>(null);
  let removeBusy = $state(false);
  async function confirmRemove() {
    if (!removing) return;
    removeBusy = true;
    try {
      await deletePushSubscription(client, removing.id);
      toast.success(m.pwa_alerts_stopped_on({ device: removing.deviceLabel }));
      removing = null;
      await refreshDevices();
    } catch (error) {
      toast.error(m.pwa_remove_failed(), { description: toPresentedError(error).message });
    } finally {
      removeBusy = false;
    }
  }

  const PHONES = new Set(['android', 'ios', 'ipados']);
  function lastSeen(d: PushDevice): string {
    if (d.disabled) return m.pwa_device_paused();
    if (d.failureCount > 0) {
      return d.lastSuccessAt
        ? m.pwa_device_not_reached_since({ date: formatDate(d.lastSuccessAt) })
        : m.pwa_device_not_reached();
    }
    return d.lastSuccessAt
      ? m.pwa_device_last_alert({ when: formatRelative(d.lastSuccessAt) })
      : m.pwa_device_no_alerts();
  }
  function kind(d: PushDevice): string {
    return d.channel === 'webpush'
      ? d.standalone
        ? m.pwa_kind_installed()
        : m.pwa_kind_browser()
      : m.pwa_kind_android();
  }
</script>

{#snippet rowText(title: string, description: string)}
  <div class="flex min-w-0 flex-col gap-0.5">
    <p class="text-sm font-medium text-foreground">{title}</p>
    <p class="text-sm text-pretty text-muted-foreground">{description}</p>
  </div>
{/snippet}

<SettingsGroup
  class="pb-8"
  id="device"
  title={m.pwa_section_title()}
  description={m.pwa_section_description({ app: appName })}
>
  <div class="flex min-w-0 flex-col gap-5">
    <ul class="flex flex-col divide-y border-y">
      {#if !IS_SPA}
        <li
          class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
          data-testid="device-app-row"
        >
          <div class="flex min-w-0 flex-1 items-start gap-3">
            <Icon name="smartphone" class="mt-0.5 shrink-0 text-muted-foreground" />
            <div class="flex min-w-0 flex-col gap-0.5">
              <p class="text-sm font-medium text-foreground">{m.pwa_app_row_title()}</p>
              <p class="text-sm text-pretty text-muted-foreground">
                {#if pwa.installed}
                  {m.pwa_app_installed_now()}
                {:else if action}
                  {m.pwa_app_can_install()}
                {:else}
                  {m.pwa_app_cant_install()}
                {/if}
              </p>
            </div>
          </div>
          {#if pwa.installed}
            <span class="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
              <Icon name="check" size={16} class="text-success" />{m.pwa_installed()}
            </span>
          {:else if action === 'prompt'}
            <Button variant="outline" size="sm" onclick={startInstall}
              >{m.pwa_hint_install()}</Button
            >
          {:else if action === 'ios-sheet'}
            <Button variant="outline" size="sm" onclick={startInstall}>{m.pwa_hint_how()}</Button>
          {:else if action === 'instructions'}
            <Popover.Root>
              <Popover.Trigger>
                {#snippet child({ props })}
                  <Button {...props} variant="outline" size="sm">{m.pwa_hint_how()}</Button>
                {/snippet}
              </Popover.Trigger>
              <Popover.Content align="end" class="max-w-72 text-sm">
                {installInstructions(pwa.platform)}
              </Popover.Content>
            </Popover.Root>
          {/if}
        </li>
      {/if}

      {#if pushVisible}
        <li
          class="flex flex-col gap-3 py-4"
          data-testid="device-push-row"
          data-state={alerts.status}
          aria-busy={alerts.status === 'loading'}
        >
          <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <!-- basis-64: on a phone the buttons wrap below rather than squeeze the text. -->
            <div class="flex min-w-0 grow basis-64 items-start gap-3">
              <Icon name="bell" class="mt-0.5 shrink-0 text-muted-foreground" />
              {#if alerts.status === 'loading'}
                <div class="flex min-w-0 flex-1 flex-col gap-2" role="status">
                  <span class="sr-only">{m.common_loading()}</span>
                  <Skeleton class="h-4 w-44" /><Skeleton class="h-4 w-72 max-w-full" />
                </div>
              {:else if alerts.status === 'unsupported'}
                {@render rowText(m.pwa_alerts_row_title(), m.pwa_alerts_unsupported())}
              {:else if alerts.status === 'ios-install'}
                {@render rowText(m.pwa_alerts_row_title(), m.pwa_alerts_ios_install())}
              {:else if alerts.status === 'denied'}
                <div class="flex min-w-0 flex-col gap-0.5">
                  <p class="text-sm font-medium text-foreground">{m.pwa_alerts_row_title()}</p>
                  <p class="text-sm text-pretty text-muted-foreground">
                    {#if native}
                      {m.pwa_alerts_denied_native({ app: appName })}
                    {:else}
                      {m.pwa_alerts_denied_web()}
                      <span class="mt-1 block">{deniedHint(pwa.platform, appName)}</span>
                    {/if}
                  </p>
                </div>
              {:else if alerts.status === 'subscribed'}
                {@render rowText(
                  m.pwa_alerts_row_title(),
                  thisDevice
                    ? m.pwa_alerts_on_device({ device: thisDevice.deviceLabel })
                    : m.pwa_alerts_on(),
                )}
              {:else}
                {@render rowText(m.pwa_alerts_row_title(), m.pwa_alerts_pitch({ app: appName }))}
              {/if}
            </div>
            <div class="flex shrink-0 flex-wrap gap-2 pl-8 sm:pl-0">
              {#if alerts.status === 'ios-install'}
                <Button variant="link" size="sm" onclick={startInstall}>{m.pwa_hint_how()}</Button>
              {:else if alerts.status === 'default' || alerts.status === 'requesting'}
                <Button
                  size="sm"
                  loading={alerts.status === 'requesting'}
                  disabled={alerts.status === 'requesting'}
                  onclick={turnOn}>{m.pwa_turn_on()}</Button
                >
              {:else if alerts.status === 'denied' && native}
                <Button variant="outline" size="sm" onclick={openSystemSettings}
                  >{m.device_perm_open_settings()}</Button
                >
              {:else if alerts.status === 'subscribed'}
                <Button variant="outline" size="sm" loading={testing} onclick={sendTest}
                  >{m.pwa_send_test()}</Button
                >
                {#if alerts.canTurnOff}
                  <Button variant="ghost" size="sm" loading={turningOff} onclick={turnOff}
                    >{m.pwa_turn_off()}</Button
                  >
                {/if}
              {/if}
            </div>
          </div>
          {#if alerts.status === 'error'}
            <Alert tone="destructive" class="sm:ml-8">
              {m.pwa_turn_on_failed()}
              {#snippet actions()}
                <Button variant="outline" size="sm" onclick={turnOn}>{m.offline_try_again()}</Button
                >
              {/snippet}
            </Alert>
          {/if}
        </li>
      {/if}
    </ul>

    {#if native && alerts.status === 'subscribed'}
      <NotificationChannels />
    {/if}

    {#if alerts.status === 'subscribed' && alerts.subscriptionId}
      <div class="flex flex-col gap-2" data-testid="device-push-businesses">
        <h3 class="text-sm font-medium text-foreground">{m.pwa_businesses_title()}</h3>
        {#if businesses.isError}
          <ErrorState
            level={3}
            title={m.pwa_businesses_failed()}
            message={toPresentedError(businesses.error).message}
            onRetry={() => businesses.refetch()}
            retrying={businesses.isFetching}
          />
        {:else if !businesses.data}
          <div class="flex flex-col divide-y border-y" aria-busy="true" role="status">
            <span class="sr-only">{m.pwa_businesses_loading()}</span>
            {#each [0, 1] as i (i)}
              <div class="flex flex-col gap-3 py-4">
                <div class="flex items-center gap-3">
                  <Skeleton class="size-8 rounded-lg" />
                  <div class="flex flex-1 flex-col gap-2">
                    <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-28" />
                  </div>
                  <Skeleton class="h-6 w-10 rounded-full" />
                </div>
                <div class="flex flex-col gap-2 sm:pl-11">
                  <Skeleton class="h-4 w-56 max-w-full" /><Skeleton class="h-4 w-72 max-w-full" />
                </div>
              </div>
            {/each}
          </div>
        {:else if ordered.length === 0}
          <p class="border-y py-4 text-sm text-muted-foreground">
            {m.pwa_businesses_none()}
          </p>
        {:else}
          <ul class="flex flex-col divide-y border-y">
            {#each ordered as business (business.id)}
              <li>
                <DevicePushBusiness
                  {business}
                  subscriptionId={alerts.subscriptionId}
                  onChanged={refreshDevices}
                />
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}

    {#if pushVisible && otherDevices.length > 0}
      <details class="group border-y text-sm" data-testid="device-push-others">
        <summary
          class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 rounded-sm py-3 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
        >
          <span
            >{m.pwa_other_devices()}
            <span class="text-muted-foreground">({otherDevices.length})</span></span
          >
          <Icon
            name="chevron-down"
            size={16}
            class="text-muted-foreground transition-transform group-open:rotate-180"
          />
        </summary>
        <ul class="flex flex-col divide-y border-t">
          {#each otherDevices as d (d.id)}
            <li class="flex items-center gap-3 py-3" data-push-device={d.id}>
              <Icon
                name={PHONES.has(d.platform) ? 'smartphone' : 'monitor'}
                class="shrink-0 text-muted-foreground"
              />
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <p class="truncate font-medium text-foreground">{d.deviceLabel}</p>
                <p class="text-muted-foreground">{kind(d)} · {lastSeen(d)}</p>
              </div>
              <IconButton
                icon="trash"
                label={m.pwa_remove_device({ device: d.deviceLabel })}
                onclick={() => (removing = d)}
              />
            </li>
          {/each}
        </ul>
      </details>
    {:else if pushVisible && devices.isError}
      <ErrorState
        level={3}
        title={m.pwa_other_devices_failed()}
        message={toPresentedError(devices.error).message}
        onRetry={() => devices.refetch()}
        retrying={devices.isFetching}
      />
    {/if}
  </div>
</SettingsGroup>

<ConfirmDialog
  open={!!removing}
  title={removing ? m.pwa_stop_title({ device: removing.deviceLabel }) : m.pwa_stop_title_this()}
  description={m.pwa_stop_body()}
  confirmLabel={m.pwa_stop_confirm()}
  tone="destructive"
  busy={removeBusy}
  onConfirm={confirmRemove}
  onCancel={() => (removing = null)}
/>
