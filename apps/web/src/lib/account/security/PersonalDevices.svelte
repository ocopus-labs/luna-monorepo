<script lang="ts">
  import {
    devicesKeys,
    fetchPersonalDevices,
    formatRelative,
    revokePersonalDevice,
    type DeviceRow,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { DEVICE_PLATFORM_LABELS } from '@ocopus/domain/browser';
  import { Badge, Button, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Your phones (native-apps-brief §4.3, NAT-03): each install of the staff
   * app enrols itself as a personal device when you sign in on it. They are
   * yours, not a business's, so they list here and not in a business's
   * Settings › Devices (which holds the paired counters and kitchen
   * screens). Removing one signs it out at once.
   */
  const queryClient = useQueryClient();
  const devices = createQuery(() => ({
    queryKey: devicesKeys.personal(),
    queryFn: () => fetchPersonalDevices(browserStaffClient()),
    staleTime: 0,
  }));
  const section = sectionState(
    () => devices,
    () => ({ isEmpty: (d) => d.devices.length === 0 }),
  );

  let target = $state<DeviceRow | null>(null);
  let confirmOpen = $state(false);

  async function remove() {
    if (!target) return;
    await revokePersonalDevice(browserStaffClient(), target.id);
    await queryClient.invalidateQueries({ queryKey: devicesKeys.personal() });
  }

  function meta(d: DeviceRow): string {
    const parts = [DEVICE_PLATFORM_LABELS[d.platform]];
    if (d.appVersion) parts.push(`app ${d.appVersion}`);
    if (d.revokedAt) parts.push(`removed ${formatRelative(d.revokedAt)}`);
    else parts.push(d.lastSeenAt ? `active ${formatRelative(d.lastSeenAt)}` : 'not seen yet');
    return parts.join(' · ');
  }
</script>

{#if section.current.status === 'loading'}
  <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading your phones">
    <li class="flex items-center gap-4 py-3.5">
      <Skeleton class="size-9 rounded-lg" />
      <div class="flex flex-1 flex-col gap-2">
        <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-64 max-w-full" />
      </div>
      <Skeleton class="h-9 w-20" />
    </li>
  </ul>
{:else if section.current.status === 'error'}
  <ErrorState
    level={3}
    title="Couldn’t load your phones"
    message={section.current.error.message}
    onRetry={() => devices.refetch()}
    retrying={devices.isFetching}
  />
{:else if section.current.status === 'empty'}
  <p class="text-sm text-muted-foreground">
    No phones yet. Sign in on the Android app and it shows up here.
  </p>
{:else}
  <ul
    class="flex flex-col divide-y border-y"
    aria-label="Your phones"
    data-testid="personal-devices"
  >
    {#each devices.data?.devices ?? [] as d (d.id)}
      <li class="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
        <span
          class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
          aria-hidden="true"><Icon name="device-phone" size={20} /></span
        >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <p class="truncate text-sm font-medium text-foreground">{d.name}</p>
          <p class="text-sm text-muted-foreground">{meta(d)}</p>
        </div>
        {#if d.revokedAt}
          <Badge>Removed</Badge>
        {:else}
          <Button
            variant="ghost"
            class="text-destructive"
            onclick={() => {
              target = d;
              confirmOpen = true;
            }}
          >
            Remove
          </Button>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<ConfirmDialog
  bind:open={confirmOpen}
  title="Remove {target?.name ?? 'this phone'}?"
  description="It is signed out now and forgets its key. Signing in on it again adds it back."
  confirmLabel="Remove phone"
  busyLabel="Removing…"
  tone="destructive"
  onConfirm={remove}
/>
