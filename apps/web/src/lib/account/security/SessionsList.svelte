<script lang="ts">
  import {
    describeUserAgent,
    deviceTimeZone,
    formatDateTime,
    formatRelative,
    orderDeviceSessions,
    type StaffDeviceSession,
  } from '@ocopus/client-core';
  import { Badge, Button, Icon, type IconName } from '@ocopus/ui';

  /**
   * Signed-in devices (PRD 01 AUTH-FR-21) as dense rows (design brief §5b):
   * device, "This device" on the current one, when it signed in and when it
   * expires in the device's zone. The current session's action is "Sign out"
   * (the full sign-out); the others are revoked after a confirm.
   */
  interface Props {
    sessions: readonly StaffDeviceSession[];
    current: { id?: string | null; token?: string | null } | null;
    onSignOutHere: () => void;
    onRevoke: (session: StaffDeviceSession, label: string) => void;
    signingOut?: boolean;
  }

  let { sessions, current, onSignOutHere, onRevoke, signingOut = false }: Props = $props();
  const timeZone = deviceTimeZone();
  const rows = $derived(orderDeviceSessions(sessions, current));

  const ICONS: Record<string, IconName> = {
    desktop: 'device-desktop',
    phone: 'device-phone',
    tablet: 'device-tablet',
    unknown: 'device-unknown',
  };
</script>

<ul class="flex flex-col divide-y border-y" aria-label="Signed-in devices">
  {#each rows as row (row.session.id)}
    {@const device = describeUserAgent(row.session.userAgent)}
    <li class="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
      <span
        class="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground {row.current
          ? 'bg-accent text-accent-foreground'
          : 'bg-muted'}"
        aria-hidden="true"
      >
        <Icon name={ICONS[device.kind] ?? 'device-unknown'} size={20} />
      </span>
      <div class="min-w-0 flex-1">
        <p class="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
          {device.label}
          {#if row.current}<Badge tone="success">This device</Badge>{/if}
          {#if row.session.impersonatedBy}<Badge tone="warning">Support access</Badge>{/if}
        </p>
        <p class="text-sm text-muted-foreground">
          {#if row.session.createdAt}
            <span title={formatDateTime(row.session.createdAt, { timeZone })}
              >Signed in {formatDateTime(row.session.createdAt, { timeZone })}</span
            >
          {/if}
          {#if !row.current && row.session.updatedAt}
            <span aria-hidden="true"> · </span>Active {formatRelative(row.session.updatedAt)}
          {/if}
          {#if row.session.expiresAt}
            <span aria-hidden="true"> · </span>Expires {formatDateTime(row.session.expiresAt, {
              timeZone,
            })}
          {/if}
        </p>
      </div>
      {#if row.current}
        <Button variant="ghost" size="sm" loading={signingOut} onclick={onSignOutHere}>
          <Icon name="logout" size={16} /> Sign out
        </Button>
      {:else}
        <Button
          variant="ghost"
          size="sm"
          aria-label="Sign out {device.label}"
          onclick={() => onRevoke(row.session, device.label)}
        >
          Sign out
        </Button>
      {/if}
    </li>
  {/each}
</ul>
