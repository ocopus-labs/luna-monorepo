<script lang="ts">
  import { accountDate, accountDateTime } from '$lib/account/time.svelte';
  import {
    describeUserAgent,
    formatRelative,
    orderDeviceSessions,
    type StaffDeviceSession,
  } from '@ocopus/client-core';
  import { Badge, Button, Icon, type IconName } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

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
  const all = $derived(orderDeviceSessions(sessions, current));
  // The current device and the four most recent others; the rest on request.
  let showAll = $state(false);
  const rows = $derived(showAll ? all : all.slice(0, 5));

  /** "Active 2 hours ago · Signed in 06/10/2026, 9:16 pm · Expires 13/10/2026". */
  function meta(s: StaffDeviceSession, isCurrent: boolean): string {
    const parts: string[] = [];
    if (isCurrent) parts.push(m.account_sessions_active_now());
    else if (s.updatedAt)
      parts.push(m.account_sessions_active_when({ when: formatRelative(s.updatedAt) }));
    if (s.createdAt)
      parts.push(m.account_sessions_signed_in({ date: accountDateTime(s.createdAt) }));
    if (s.expiresAt) parts.push(m.account_sessions_expires({ date: accountDate(s.expiresAt) }));
    return parts.join(' · ');
  }

  const ICONS: Record<string, IconName> = {
    desktop: 'device-desktop',
    phone: 'device-phone',
    tablet: 'device-tablet',
    unknown: 'device-unknown',
  };
</script>

<ul class="flex flex-col divide-y border-y" aria-label={m.account_sessions_list()}>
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
          {#if row.current}<Badge tone="success">{m.account_sessions_this_device()}</Badge>{/if}
          {#if row.session.impersonatedBy}<Badge tone="warning"
              >{m.account_sessions_support()}</Badge
            >{/if}
        </p>
        <p class="text-sm text-muted-foreground">
          {meta(row.session, row.current)}
        </p>
      </div>
      {#if row.current}
        <Button variant="ghost" size="sm" loading={signingOut} onclick={onSignOutHere}>
          <Icon name="logout" size={16} />
          {m.account_sessions_sign_out()}
        </Button>
      {:else}
        <Button
          variant="ghost"
          size="sm"
          aria-label={m.account_sessions_sign_out_aria({ device: device.label })}
          onclick={() => onRevoke(row.session, device.label)}
        >
          {m.account_sessions_sign_out()}
        </Button>
      {/if}
    </li>
  {/each}
</ul>
{#if all.length > 5}
  <div>
    <Button variant="ghost" size="sm" onclick={() => (showAll = !showAll)}>
      {showAll
        ? m.account_privacy_history_show_fewer()
        : m.account_sessions_show_all({ count: String(all.length) })}
    </Button>
  </div>
{/if}
