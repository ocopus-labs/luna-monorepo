<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    ErrorState,
    Icon,
    PageEmpty,
    PageHeader,
    Skeleton,
    StatusBadge,
    type BadgeTone,
    type IconName,
  } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { publicEnv } from '$lib/env';
  import { inAndroidApp, nativePermission } from '$lib/native/permission-prompt.svelte';
  import {
    PERMISSION_NAMES,
    rowAction,
    type PermissionName,
    type PermissionStatus,
  } from '$lib/native/permissions';
  import type { PermissionsSnapshot } from '$lib/native/luna-shell';

  /**
   * Account › This device › Permissions (Android app): each permission Luna
   * uses, whether it is allowed and why, with Allow (our reason, then
   * Android's dialog) or Open settings once it is refused for good. Read
   * again whenever the app comes back from Android settings.
   */
  const app = publicEnv().PUBLIC_APP_NAME;
  const android = inAndroidApp();
  let snapshot = $state<PermissionsSnapshot | null>(null);
  let failed = $state(false);
  let busy = $state<PermissionName | null>(null);

  async function load() {
    failed = false;
    try {
      const shell = await import('$lib/native/luna-shell');
      snapshot = await shell.readPermissions();
    } catch {
      failed = true;
    }
  }

  onMount(() => {
    if (!android) return;
    void load();
    const again = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  });

  async function allow(name: PermissionName) {
    busy = name;
    try {
      await nativePermission(name);
    } finally {
      busy = null;
      await load();
    }
  }

  async function openSettings() {
    const shell = await import('$lib/native/luna-shell');
    await shell.openAppSettings();
  }

  const ICONS: Record<PermissionName, IconName> = {
    location: 'locate',
    notifications: 'notifications',
    camera: 'camera',
    nearby: 'bluetooth',
  };

  function label(name: PermissionName): string {
    switch (name) {
      case 'location':
        return m.device_perm_name_location();
      case 'notifications':
        return m.device_perm_name_notifications();
      case 'camera':
        return m.device_perm_name_camera();
      default:
        return m.device_perm_name_nearby();
    }
  }

  function why(name: PermissionName): string {
    switch (name) {
      case 'location':
        return m.device_perm_why_location();
      case 'notifications':
        return m.device_perm_why_notifications();
      case 'camera':
        return m.device_perm_why_camera();
      default:
        return m.device_perm_why_nearby();
    }
  }

  function badge(
    name: PermissionName,
    status: PermissionStatus,
  ): { tone: Exclude<BadgeTone, 'outline'>; text: string } {
    switch (status) {
      case 'granted':
        return {
          tone: 'success',
          text:
            name === 'location' && snapshot && !snapshot.preciseLocation
              ? m.device_perm_status_approximate()
              : m.device_perm_status_granted(),
        };
      case 'prompt':
        return { tone: 'neutral', text: m.device_perm_status_prompt() };
      case 'denied':
        return { tone: 'warning', text: m.device_perm_status_denied() };
      case 'blocked':
        return { tone: 'warning', text: m.device_perm_status_blocked() };
      default:
        return { tone: 'neutral', text: m.device_perm_status_unavailable() };
    }
  }
</script>

<svelte:head><title>{m.device_perm_page_title()} · {app}</title></svelte:head>

<PageHeader
  class="pb-8 sm:pb-10"
  title={m.device_perm_page_title()}
  description={m.device_perm_page_lead({ app })}
/>

{#if !android}
  <PageEmpty
    kind="first-run"
    icon="device-phone"
    title={m.device_perm_page_title()}
    description={m.device_perm_app_only()}
  />
{:else if failed && !snapshot}
  <ErrorState
    level={2}
    title={m.device_perm_load_failed()}
    message={m.error_server_body_later()}
    onRetry={load}
  />
{:else}
  <ul
    class="flex flex-col divide-y border-y"
    aria-busy={!snapshot}
    data-testid="device-permissions"
  >
    {#each PERMISSION_NAMES as name (name)}
      {@const status = snapshot?.[name]}
      <li class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4">
        <div class="flex min-w-0 grow basis-64 items-start gap-3">
          <Icon name={ICONS[name]} class="mt-0.5 shrink-0 text-muted-foreground" />
          <div class="flex min-w-0 flex-col gap-0.5">
            <p class="text-sm font-medium text-foreground">{label(name)}</p>
            <p class="text-sm text-pretty text-muted-foreground">{why(name)}</p>
            {#if name === 'location' && status === 'granted' && snapshot?.locationServices === false}
              <p class="text-sm text-pretty text-warning">
                {m.device_perm_location_services_off()}
              </p>
            {/if}
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-3 pl-8 sm:pl-0">
          {#if status}
            {@const shown = badge(name, status)}
            <StatusBadge tone={shown.tone} label={shown.text} />
            {#if rowAction(status) === 'allow'}
              <Button
                size="sm"
                loading={busy === name}
                disabled={busy !== null}
                onclick={() => allow(name)}>{m.device_perm_allow()}</Button
              >
            {:else if rowAction(status) === 'settings'}
              <Button variant="outline" size="sm" onclick={openSettings}
                >{m.device_perm_open_settings()}</Button
              >
            {/if}
          {:else}
            <Skeleton class="h-6 w-24 rounded-full" />
          {/if}
        </div>
      </li>
    {/each}
  </ul>
{/if}
