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
  import { Badge, Button, ErrorState, Icon, PageHeader, SettingsGroup, Skeleton } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { accountZoneLabel } from '$lib/account/time.svelte';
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

<svelte:head
  ><title>{m.account_security_page_title({ app: env.PUBLIC_APP_NAME })}</title></svelte:head
>

<div class="flex flex-col gap-8">
  <PageHeader title={m.account_security_title()} description={m.account_security_lead()} />

  <SettingsGroup
    id="password"
    title={m.account_security_password_title()}
    description={m.account_security_password_description()}
  >
    <div class="flex min-w-0 flex-col gap-5">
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
          title={m.account_security_accounts_failed()}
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
    </div>
  </SettingsGroup>

  <SettingsGroup
    id="two-factor"
    title={m.account_security_2fa_title()}
    description={m.account_security_2fa_description()}
  >
    {#snippet aside()}
      {#if session.data}
        {#if twoFactorOn}<Badge tone="success">{m.account_security_on()}</Badge>{:else}<Badge
            >{m.account_security_off()}</Badge
          >{/if}
      {/if}
    {/snippet}
    <div class="flex min-w-0 flex-col gap-5">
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
          title={m.account_security_session_failed()}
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
              ><Icon
                name="two-factor"
                variant={twoFactorOn ? 'duotone' : 'linear'}
                size={20}
              /></span
            >
            <div class="min-w-0">
              <p class="text-sm font-medium text-foreground">
                {twoFactorOn ? m.account_security_2fa_app() : m.account_security_2fa_none()}
              </p>
              <p class="text-sm text-muted-foreground">
                {twoFactorOn
                  ? m.account_security_2fa_on_body()
                  : hasPassword
                    ? m.account_security_2fa_off_body()
                    : m.account_security_2fa_needs_password()}
              </p>
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            {#if twoFactorOn}
              <Button variant="outline" onclick={() => openTwoFactor('regenerate')}>
                {m.account_security_new_codes()}
              </Button>
              <Button
                variant="ghost"
                class="text-destructive"
                onclick={() => openTwoFactor('disable')}
              >
                {m.account_2fa_turn_off()}
              </Button>
            {:else}
              <Button disabled={!hasPassword} onclick={() => openTwoFactor('enable')}
                >{m.account_security_turn_on()}</Button
              >
            {/if}
          </div>
        </div>
        <p class="border-t pt-4 text-sm leading-6 text-pretty text-muted-foreground">
          <RichText text={m.account_security_lost_phone({ email: slot('email') })}
            >{#snippet part()}<a
                class="font-medium text-primary underline-offset-4 hover:underline"
                href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
              >{/snippet}</RichText
          >
        </p>
      {/if}
    </div>
  </SettingsGroup>

  <SettingsGroup
    id="devices"
    title={m.account_security_devices_title()}
    description={m.account_security_devices_description({ zone })}
  >
    {#snippet aside()}
      {#if sessions.data}
        <Badge
          tone="neutral"
          aria-label={m.account_security_signed_in_count({ count: String(sessions.data.length) })}
          >{sessions.data.length}</Badge
        >
      {/if}
    {/snippet}
    <div class="flex min-w-0 flex-col gap-5">
      {#if sessionsSection.current.status === 'loading'}
        <ul
          class="flex flex-col divide-y border-y"
          aria-busy="true"
          aria-label={m.account_security_devices_loading()}
        >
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
          title={m.account_security_devices_failed()}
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
              {m.account_security_unrecognised()}
            </p>
            <Button variant="outline" onclick={() => (revokeAllOpen = true)}>
              {m.account_security_sign_out_others()}
            </Button>
          </div>
        {:else}
          <p class="text-sm text-muted-foreground">{m.account_security_only_this()}</p>
        {/if}
      {/if}
    </div>
  </SettingsGroup>

  <SettingsGroup
    id="phones"
    title={m.account_phones_list()}
    description={m.account_security_phones_description()}
  >
    <div class="flex min-w-0 flex-col gap-5">
      <PersonalDevices />
    </div>
  </SettingsGroup>

  <SettingsGroup
    id="support-access"
    title={m.account_security_support_title()}
    description={m.account_security_support_description({ zone })}
  >
    <div class="flex min-w-0 flex-col gap-5">
      {#if supportSection.current.status === 'loading'}
        <ul
          class="flex flex-col divide-y border-y"
          aria-busy="true"
          aria-label={m.account_security_support_loading()}
        >
          <li class="py-3.5"><Skeleton class="h-4 w-80 max-w-full" /></li>
        </ul>
      {:else if supportSection.current.status === 'error'}
        <ErrorState
          level={3}
          title={m.account_security_support_failed()}
          message={supportSection.current.error.message}
          onRetry={() => support.refetch()}
          retrying={support.isFetching}
        />
      {:else if (support.data ?? []).length === 0}
        <p class="text-sm text-muted-foreground">{m.account_security_support_never()}</p>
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
                  {s.supportAgent
                    ? m.account_security_support_agent({ name: s.supportAgent })
                    : m.account_security_support_team()}
                  · {impersonationModeLabel(s.mode).toLowerCase()}
                </p>
                {#if s.reason}<p class="text-sm break-words text-muted-foreground">
                    {s.reason}
                  </p>{/if}
                <p class="text-xs text-muted-foreground tabular-nums">
                  {s.endedAt
                    ? m.account_security_support_range({
                        start: formatDateTime(s.startedAt),
                        end: formatDateTime(s.endedAt),
                      })
                    : formatDateTime(s.startedAt)}
                </p>
              </div>
              {#if s.active}<Badge tone="warning">{m.account_security_support_now()}</Badge>{/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </SettingsGroup>
</div>

<TwoFactorDialog
  bind:open={twoFactorOpen}
  mode={twoFactorMode}
  email={data.user.email}
  onChanged={refreshSession}
/>

<ConfirmDialog
  bind:open={revokeOpen}
  title={revokeTarget?.label
    ? m.account_security_revoke_title({ device: revokeTarget.label })
    : m.account_security_revoke_title_this()}
  description={m.account_security_revoke_body()}
  confirmLabel={m.account_security_revoke_confirm()}
  busyLabel={m.account_security_signing_out()}
  onConfirm={revokeOne}
/>

<ConfirmDialog
  bind:open={revokeAllOpen}
  title={m.account_security_revoke_all_title()}
  description={m.account_security_revoke_all_body()}
  confirmLabel={m.account_security_revoke_all_confirm({ count: others.length })}
  busyLabel={m.account_security_signing_out()}
  onConfirm={revokeOthers}
/>
