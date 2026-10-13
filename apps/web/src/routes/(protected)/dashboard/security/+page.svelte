<script lang="ts">
  import {
    adminConsoleKeys,
    fetchSupportAccess,
    formatDateTime,
    impersonationModeLabel,
    parseDeviceSessions,
    queryKeys,
    type StaffDeviceSession,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { Badge, Button, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { accountZoneLabel } from '$lib/account/time.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import PasswordSection from '$lib/account/security/PasswordSection.svelte';
  import PersonalDevices from '$lib/account/security/PersonalDevices.svelte';
  import SessionsList from '$lib/account/security/SessionsList.svelte';
  import TwoFactorDialog from '$lib/account/security/TwoFactorDialog.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffAuth, browserStaffClient, signOutEverywhere } from '$lib/session/staff';
  import type { PageProps } from './$types';

  // PRD 01 §5.5. Every section loads on its own (FND-FR-34) and is re-read
  // after each change; the 2FA state comes from a fresh get-session
  // (AUTH-FR-20), never from what the page last did.
  let { data }: PageProps = $props();
  const env = publicEnv();
  const queryClient = useQueryClient();
  const auth = browserStaffAuth();

  const session = createQuery(() => ({
    queryKey: queryKeys.account.session(),
    queryFn: () => auth.getSession({ fresh: true }),
    staleTime: 0,
  }));
  const accounts = createQuery(() => ({
    queryKey: queryKeys.account.linkedAccounts(),
    queryFn: () => auth.listAccounts(),
  }));
  const sessions = createQuery(() => ({
    queryKey: queryKeys.account.sessions(),
    queryFn: async () => parseDeviceSessions(await auth.listSessions()),
    staleTime: 0,
  }));

  const sessionSection = sectionState(
    () => session,
    () => ({ isEmpty: () => false }),
  );
  const accountsSection = sectionState(
    () => accounts,
    () => ({ isEmpty: () => false }),
  );
  const sessionsSection = sectionState(() => sessions);
  const support = createQuery(() => ({
    queryKey: adminConsoleKeys.supportAccess(),
    queryFn: () => fetchSupportAccess(browserStaffClient()),
    staleTime: 0,
  }));
  const supportSection = sectionState(
    () => support,
    () => ({ isEmpty: () => false }),
  );

  const hasPassword = $derived(
    accounts.data ? accounts.data.some((a) => a.providerId === 'credential') : true,
  );
  const twoFactorOn = $derived(session.data?.user.twoFactorEnabled === true);
  const current = $derived(
    session.data ? { id: session.data.session.id, token: session.data.session.token } : null,
  );
  const others = $derived(
    (sessions.data ?? []).filter((s) => s.id !== current?.id && s.token !== current?.token),
  );
  const zone = $derived(accountZoneLabel());

  let twoFactorMode = $state<'enable' | 'regenerate' | 'disable'>('enable');
  let twoFactorOpen = $state(false);
  function openTwoFactor(mode: typeof twoFactorMode) {
    twoFactorMode = mode;
    twoFactorOpen = true;
  }

  async function refreshSession() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.account.session() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.account.sessions() }),
      invalidate('app:session'),
    ]);
  }

  let revokeTarget = $state<{ session: StaffDeviceSession; label: string } | null>(null);
  let revokeOpen = $state(false);
  let revokeAllOpen = $state(false);
  let signingOut = $state(false);

  async function revokeOne() {
    if (!revokeTarget) return;
    await auth.revokeSession({ token: revokeTarget.session.token });
    await queryClient.invalidateQueries({ queryKey: queryKeys.account.sessions() });
  }

  async function revokeOthers() {
    await auth.revokeOtherSessions();
    await queryClient.invalidateQueries({ queryKey: queryKeys.account.sessions() });
  }

  async function signOutHere() {
    signingOut = true;
    await signOutEverywhere(queryClient).catch(() => (signingOut = false));
  }
</script>

<svelte:head><title>Security · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Security"
    lead="Your password, two-step verification and the devices signed in to your account."
  />

  <SettingsSection
    id="password"
    title="Password"
    description="Changing it can sign out every other device at the same time."
  >
    {#if accountsSection.current.status === 'loading'}
      <div class="flex items-center gap-3" aria-busy="true">
        <Skeleton class="size-9 rounded-lg" />
        <div class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-64" />
        </div>
      </div>
    {:else if accountsSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t check how you sign in"
        message={accountsSection.current.error.message}
        onRetry={() => accounts.refetch()}
        retrying={accounts.isFetching}
      />
    {:else}
      <PasswordSection
        email={data.user.email}
        {hasPassword}
        onChanged={async ({ revokedOthers, passwordSet }) => {
          if (passwordSet)
            await queryClient.invalidateQueries({ queryKey: queryKeys.account.linkedAccounts() });
          if (revokedOthers || passwordSet) await refreshSession();
        }}
      />
    {/if}
  </SettingsSection>

  <SettingsSection
    id="two-factor"
    title="Two-step verification"
    description="A 6-digit code from an authenticator app, as well as your password, each time you sign in."
  >
    {#snippet aside()}
      {#if session.data}
        {#if twoFactorOn}<Badge tone="success">On</Badge>{:else}<Badge>Off</Badge>{/if}
      {/if}
    {/snippet}
    {#if sessionSection.current.status === 'loading'}
      <div class="flex items-center gap-3" aria-busy="true">
        <Skeleton class="size-9 rounded-lg" />
        <div class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-72" />
        </div>
      </div>
    {:else if sessionSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load your sign-in settings"
        message={sessionSection.current.error.message}
        onRetry={() => session.refetch()}
        retrying={session.isFetching}
      />
    {:else}
      <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div class="flex min-w-0 items-start gap-3">
          <span
            class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg {twoFactorOn
              ? 'bg-accent text-accent-foreground'
              : 'bg-muted text-muted-foreground'}"
            aria-hidden="true"
            ><Icon name="two-factor" variant={twoFactorOn ? 'duotone' : 'linear'} size={20} /></span
          >
          <div class="min-w-0">
            <p class="text-sm font-medium text-foreground">
              {twoFactorOn ? 'Authenticator app' : 'Not set up'}
            </p>
            <p class="text-sm text-muted-foreground">
              {twoFactorOn
                ? 'Codes from your app are needed to sign in.'
                : hasPassword
                  ? 'Anyone with your password can sign in.'
                  : 'Set a password first; two-step verification asks for it.'}
            </p>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          {#if twoFactorOn}
            <Button variant="outline" onclick={() => openTwoFactor('regenerate')}>
              New backup codes
            </Button>
            <Button
              variant="ghost"
              class="text-destructive"
              onclick={() => openTwoFactor('disable')}
            >
              Turn off
            </Button>
          {:else}
            <Button disabled={!hasPassword} onclick={() => openTwoFactor('enable')}>Turn on</Button>
          {/if}
        </div>
      </div>
      <p class="border-t pt-4 text-sm leading-6 text-pretty text-muted-foreground">
        Lost your phone? Sign in with one of your backup codes. If you have none left, email
        <a
          class="font-medium text-primary underline-offset-4 hover:underline"
          href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
        > from your account’s address and we’ll turn it off after checking it’s you.
      </p>
    {/if}
  </SettingsSection>

  <SettingsSection
    id="devices"
    title="Signed-in devices"
    description="Times are in {zone}. Change the time zone on your Profile."
  >
    {#snippet aside()}
      {#if sessions.data}
        <Badge tone="neutral" aria-label="{sessions.data.length} signed in"
          >{sessions.data.length}</Badge
        >
      {/if}
    {/snippet}
    {#if sessionsSection.current.status === 'loading'}
      <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading devices">
        {#each [0, 1] as i (i)}
          <li class="flex items-center gap-4 py-3.5">
            <Skeleton class="size-9 rounded-lg" />
            <div class="flex flex-1 flex-col gap-2">
              <Skeleton class="h-4 w-36" /><Skeleton class="h-4 w-80 max-w-full" />
            </div>
            <Skeleton class="h-9 w-20" />
          </li>
        {/each}
      </ul>
    {:else if sessionsSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load your devices"
        message={sessionsSection.current.error.message}
        onRetry={() => sessions.refetch()}
        retrying={sessions.isFetching}
      />
    {:else}
      <SessionsList
        sessions={sessions.data ?? []}
        {current}
        {signingOut}
        onSignOutHere={signOutHere}
        onRevoke={(s, label) => {
          revokeTarget = { session: s, label };
          revokeOpen = true;
        }}
      />
      {#if others.length > 0}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-sm text-muted-foreground">
            Don’t recognise a device? Sign it out, then change your password.
          </p>
          <Button variant="outline" onclick={() => (revokeAllOpen = true)}>
            Sign out of all other devices
          </Button>
        </div>
      {:else}
        <p class="text-sm text-muted-foreground">Only this device is signed in.</p>
      {/if}
    {/if}
  </SettingsSection>

  <SettingsSection
    id="phones"
    title="Your phones"
    description="The Android app on your own phone or tablet. Each one is tied to its own key; remove one you've lost or replaced."
  >
    <PersonalDevices />
  </SettingsSection>

  <SettingsSection
    id="support-access"
    title="Support access"
    description="When our support team opens your account to help, it shows here and you get an email with the reason. Times are in {zone}."
  >
    {#if supportSection.current.status === 'loading'}
      <ul
        class="flex flex-col divide-y border-y"
        aria-busy="true"
        aria-label="Loading support access"
      >
        <li class="py-3.5"><Skeleton class="h-4 w-80 max-w-full" /></li>
      </ul>
    {:else if supportSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load support access"
        message={supportSection.current.error.message}
        onRetry={() => support.refetch()}
        retrying={support.isFetching}
      />
    {:else if (support.data ?? []).length === 0}
      <p class="text-sm text-muted-foreground">Support has never opened your account.</p>
    {:else}
      <ul class="flex flex-col divide-y border-y" data-testid="support-access">
        {#each support.data ?? [] as s (s.id)}
          <li class="flex flex-wrap items-start gap-x-4 gap-y-1 py-3.5">
            <span
              class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
              aria-hidden="true"><Icon name="eye" size={16} /></span
            >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <p class="text-sm font-medium text-foreground">
                {s.supportAgent ? `${s.supportAgent} from support` : 'Our support team'}
                · {impersonationModeLabel(s.mode).toLowerCase()}
              </p>
              {#if s.reason}<p class="text-sm break-words text-muted-foreground">{s.reason}</p>{/if}
              <p class="text-xs text-muted-foreground tabular-nums">
                {formatDateTime(s.startedAt)}{s.endedAt ? ` to ${formatDateTime(s.endedAt)}` : ''}
              </p>
            </div>
            {#if s.active}<Badge tone="warning">Happening now</Badge>{/if}
          </li>
        {/each}
      </ul>
    {/if}
  </SettingsSection>
</div>

<TwoFactorDialog
  bind:open={twoFactorOpen}
  mode={twoFactorMode}
  email={data.user.email}
  onChanged={refreshSession}
/>

<ConfirmDialog
  bind:open={revokeOpen}
  title="Sign out {revokeTarget?.label ?? 'this device'}?"
  description="It will need your password, and a code if two-step verification is on, to sign in again."
  confirmLabel="Sign out device"
  busyLabel="Signing out…"
  onConfirm={revokeOne}
/>

<ConfirmDialog
  bind:open={revokeAllOpen}
  title="Sign out of all other devices?"
  description="Every device except this one is signed out now. Counter tablets and phones will need to sign in again."
  confirmLabel="Sign out {others.length} {others.length === 1 ? 'device' : 'devices'}"
  busyLabel="Signing out…"
  onConfirm={revokeOthers}
/>
