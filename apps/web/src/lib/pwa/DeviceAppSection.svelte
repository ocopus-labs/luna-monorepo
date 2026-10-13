<script lang="ts">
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
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { onMount, untrack } from 'svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { publicEnv } from '$lib/env';
  import { IS_SPA } from '$lib/platform';
  import { browserStaffClient } from '$lib/session/staff';
  import DevicePushBusiness from './DevicePushBusiness.svelte';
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

  const thisDevice = $derived(
    devices.data?.find((d) => d.id === alerts.subscriptionId) ?? null,
  );
  const otherDevices = $derived(
    devices.data?.filter((d) => d.id !== alerts.subscriptionId) ?? [],
  );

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
      toast.success('Alerts are on for this device');
      await refreshDevices();
    }
  }

  let testing = $state(false);
  async function sendTest() {
    testing = true;
    try {
      await alerts.sendTest();
      toast.success('Test alert sent', { description: 'It can take a few seconds to arrive.' });
    } catch (error) {
      toast.error('Couldn’t send a test alert', { description: toPresentedError(error).message });
    } finally {
      testing = false;
    }
  }

  let turningOff = $state(false);
  async function turnOff() {
    turningOff = true;
    try {
      await alerts.turnOff();
      toast.success('Alerts are off on this device');
      await refreshDevices();
    } catch (error) {
      toast.error('Couldn’t turn alerts off', { description: toPresentedError(error).message });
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
      toast.success(`Alerts stopped on ${removing.deviceLabel}`);
      removing = null;
      await refreshDevices();
    } catch (error) {
      toast.error('Couldn’t remove that device', { description: toPresentedError(error).message });
    } finally {
      removeBusy = false;
    }
  }

  const PHONES = new Set(['android', 'ios', 'ipados']);
  function lastSeen(d: PushDevice): string {
    if (d.disabled) return 'Paused after repeated delivery failures';
    if (d.failureCount > 0) {
      return d.lastSuccessAt
        ? `Not reached since ${formatDate(d.lastSuccessAt)}`
        : 'Not reached yet';
    }
    return d.lastSuccessAt ? `Last alert ${formatRelative(d.lastSuccessAt)}` : 'No alerts yet';
  }
  function kind(d: PushDevice): string {
    return d.channel === 'webpush' ? (d.standalone ? 'Installed app' : 'Browser') : 'Android app';
  }
</script>

{#snippet rowText(title: string, description: string)}
  <div class="flex min-w-0 flex-col gap-0.5">
    <p class="text-sm font-medium text-foreground">{title}</p>
    <p class="text-sm text-pretty text-muted-foreground">{description}</p>
  </div>
{/snippet}

<SettingsSection
  id="device"
  title="This device"
  description="How {appName} opens and alerts you on the phone, tablet or computer you’re using now."
>
  <ul class="flex flex-col divide-y border-y">
    {#if !IS_SPA}
      <li
        class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
        data-testid="device-app-row"
      >
        <div class="flex min-w-0 flex-1 items-start gap-3">
          <Icon name="smartphone" class="mt-0.5 shrink-0 text-muted-foreground" />
          <div class="flex min-w-0 flex-col gap-0.5">
            <p class="text-sm font-medium text-foreground">App on this device</p>
            <p class="text-sm text-pretty text-muted-foreground">
              {#if pwa.installed}
                Installed. You’re using it now.
              {:else if action}
                Open the POS, orders and kitchen display like an app, full screen, from your home
                screen.
              {:else}
                This browser can’t install apps. Chrome, Edge or Safari can.
              {/if}
            </p>
          </div>
        </div>
        {#if pwa.installed}
          <span class="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            <Icon name="check" size={16} class="text-success" />Installed
          </span>
        {:else if action === 'prompt'}
          <Button variant="outline" size="sm" onclick={startInstall}>Install</Button>
        {:else if action === 'ios-sheet'}
          <Button variant="outline" size="sm" onclick={startInstall}>How to install</Button>
        {:else if action === 'instructions'}
          <Popover.Root>
            <Popover.Trigger>
              {#snippet child({ props })}
                <Button {...props} variant="outline" size="sm">How to install</Button>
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
                <span class="sr-only">Loading</span>
                <Skeleton class="h-4 w-44" /><Skeleton class="h-4 w-72 max-w-full" />
              </div>
            {:else if alerts.status === 'unsupported'}
              {@render rowText('Order alerts on this device', 'This browser can’t show alerts.')}
            {:else if alerts.status === 'ios-install'}
              {@render rowText(
                'Order alerts on this device',
                'On iPhone and iPad, alerts need the Home Screen app.',
              )}
            {:else if alerts.status === 'denied'}
              <div class="flex min-w-0 flex-col gap-0.5">
                <p class="text-sm font-medium text-foreground">Order alerts on this device</p>
                <p class="text-sm text-pretty text-muted-foreground">
                  {#if native}
                    Notifications are off for {appName} on this phone. Turn them on in Android
                    Settings › Apps › {appName} › Notifications.
                  {:else}
                    Alerts are blocked for this site. Allow notifications in your browser or system
                    settings, then reload.
                    <span class="mt-1 block">{deniedHint(pwa.platform, appName)}</span>
                  {/if}
                </p>
              </div>
            {:else if alerts.status === 'subscribed'}
              {@render rowText(
                'Order alerts on this device',
                thisDevice ? `On · ${thisDevice.deviceLabel}` : 'On',
              )}
            {:else}
              {@render rowText(
                'Order alerts on this device',
                `Get a notification for new QR orders and orders that are ready, even when ${appName} is closed.`,
              )}
            {/if}
          </div>
          <div class="flex shrink-0 flex-wrap gap-2 pl-8 sm:pl-0">
            {#if alerts.status === 'ios-install'}
              <Button variant="link" size="sm" onclick={startInstall}>How to install</Button>
            {:else if alerts.status === 'default' || alerts.status === 'requesting'}
              <Button
                size="sm"
                loading={alerts.status === 'requesting'}
                disabled={alerts.status === 'requesting'}
                onclick={turnOn}>Turn on</Button
              >
            {:else if alerts.status === 'subscribed'}
              <Button variant="outline" size="sm" loading={testing} onclick={sendTest}
                >Send test</Button
              >
              {#if alerts.canTurnOff}
                <Button variant="ghost" size="sm" loading={turningOff} onclick={turnOff}
                  >Turn off</Button
                >
              {/if}
            {/if}
          </div>
        </div>
        {#if alerts.status === 'error'}
          <Alert tone="destructive" class="sm:ml-8">
            Couldn’t turn on alerts. Try again.
            {#snippet actions()}
              <Button variant="outline" size="sm" onclick={turnOn}>Try again</Button>
            {/snippet}
          </Alert>
        {/if}
      </li>
    {/if}
  </ul>

  {#if alerts.status === 'subscribed' && alerts.subscriptionId}
    <div class="flex flex-col gap-2" data-testid="device-push-businesses">
      <h3 class="text-sm font-medium text-foreground">Alerts from your businesses</h3>
      {#if businesses.isError}
        <ErrorState
          level={3}
          title="Couldn’t load your businesses"
          message={toPresentedError(businesses.error).message}
          onRetry={() => businesses.refetch()}
          retrying={businesses.isFetching}
        />
      {:else if !businesses.data}
        <div class="flex flex-col divide-y border-y" aria-busy="true" role="status">
          <span class="sr-only">Loading your businesses</span>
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
          You’re not a member of an active business yet.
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
        <span>Other devices <span class="text-muted-foreground">({otherDevices.length})</span></span>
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
              label="Remove {d.deviceLabel}"
              onclick={() => (removing = d)}
            />
          </li>
        {/each}
      </ul>
    </details>
  {:else if pushVisible && devices.isError}
    <ErrorState
      level={3}
      title="Couldn’t load your other devices"
      message={toPresentedError(devices.error).message}
      onRetry={() => devices.refetch()}
      retrying={devices.isFetching}
    />
  {/if}
</SettingsSection>

<ConfirmDialog
  open={!!removing}
  title="Stop alerts on {removing?.deviceLabel ?? 'this device'}?"
  description="That device stops getting order alerts from every business. It can turn them on again from its own Notifications page."
  confirmLabel="Stop alerts"
  tone="destructive"
  busy={removeBusy}
  onConfirm={confirmRemove}
  onCancel={() => (removing = null)}
/>
