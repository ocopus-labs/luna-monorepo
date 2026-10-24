<script lang="ts">
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import {
    BAN_DURATIONS,
    adminBillingView,
    adminConsoleKeys,
    adminUserAction,
    banAdminUser,
    deleteAdminUser,
    fetchAdminUser,
    fetchAdminUserSessions,
    formatDateTime,
    revokeAdminUserSessions,
    setAdminUserRole,
    toPresentedError,
    UserInputError,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    ErrorState,
    Field,
    Icon,
    Select,
    Skeleton,
    StatusBadge,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import ImpersonateDialog from '$lib/admin/ImpersonateDialog.svelte';
  import { businessStatusView, businessTypeLabel, dateOrDash, roleLabel } from '$lib/admin/format';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa05 User detail (platform-admin §15.1): who they are, the businesses
   * they own (each with its own plan) and belong to, their sessions, and the
   * account actions: verify email, send a reset code, turn off 2FA, ban
   * (timed, ≤ 1 year), role (granting super admin asks for a code),
   * impersonate, delete (refused while they own or pay for anything).
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const id = $derived(page.params.id ?? '');

  const detail = createQuery(() => ({
    queryKey: adminConsoleKeys.user(id),
    queryFn: () => fetchAdminUser(client, id),
    staleTime: 0,
  }));
  const section = sectionState(
    () => detail,
    () => ({ isEmpty: () => false }),
  );
  const sessions = createQuery(() => ({
    queryKey: adminConsoleKeys.userSessions(id),
    queryFn: () => fetchAdminUserSessions(client, id),
    staleTime: 0,
  }));

  const refresh = () => queryClient.invalidateQueries({ queryKey: adminConsoleKeys.all });

  async function simple(action: Parameters<typeof adminUserAction>[2], done: string) {
    try {
      await adminUserAction(client, id, action);
      await refresh();
      toast.success(done);
    } catch (error) {
      toast.error('That didn’t work', { description: toPresentedError(error).message });
    }
  }

  let banOpen = $state(false);
  let banReason = $state('');
  let banFor = $state('7d');
  async function ban() {
    if (banReason.trim().length < 3) throw new UserInputError('Give a reason.');
    const seconds = BAN_DURATIONS.find((d) => d.value === banFor)?.seconds ?? null;
    await banAdminUser(client, id, {
      reason: banReason.trim(),
      ...(seconds ? { expiresIn: seconds } : {}),
    });
    banReason = '';
    await refresh();
    toast.success('User banned', { description: 'Their sessions were signed out.' });
  }

  let roleOpen = $state(false);
  let roleReason = $state('');
  async function changeRole(next: 'user' | 'super_admin') {
    if (roleReason.trim().length < 3) throw new UserInputError('Give a reason.');
    await withStepUp(() => setAdminUserRole(client, id, next, roleReason.trim()));
    roleReason = '';
    await refresh();
    toast.success(next === 'super_admin' ? 'Now a super admin' : 'No longer a super admin');
  }

  let signOutOpen = $state(false);
  let deleteOpen = $state(false);
  let impersonateOpen = $state(false);
  async function remove() {
    await deleteAdminUser(client, id);
    await refresh();
    toast.success('Account deleted', { description: 'Their details were anonymised.' });
    await goto('/admin/users');
  }
</script>

<svelte:head
  ><title>{detail.data?.name ?? detail.data?.email ?? 'User'} · Admin · {env.PUBLIC_APP_NAME}</title
  ></svelte:head
>

<div class="flex flex-col gap-8">
  <a
    href="/admin/users"
    class="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    ><Icon name="arrow-left" size={16} /> Users</a
  >

  {#if section.current.status === 'loading'}
    <div class="flex flex-col gap-3" aria-busy="true" aria-label="Loading the user">
      <Skeleton class="h-9 w-64" /><Skeleton class="h-4 w-80" /><Skeleton
        class="mt-6 h-40 w-full"
      />
    </div>
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load this user"
      message={section.current.error.message}
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    />
  {:else if detail.data}
    {@const u = detail.data}
    {@const admin = u.role === 'super_admin'}
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex min-w-0 flex-col gap-2">
        <h1
          class="text-[1.75rem] leading-tight font-semibold tracking-[-0.03em] text-foreground sm:text-[2rem]"
        >
          {u.name || u.email}
        </h1>
        <div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {#if u.name}<span>{u.email}</span>{/if}
          {#if admin}<Badge tone="info">Super admin</Badge>{/if}
          {#if u.banned}<StatusBadge tone="destructive" label="Banned" />{/if}
          {#if !u.emailVerified}<StatusBadge tone="warning" label="Email not verified" />{/if}
          <span
            >2FA {u.twoFactorEnabled ? 'on' : 'off'} · joined {dateOrDash(u.createdAt)} · last sign-in
            {u.lastLogin ? formatDateTime(u.lastLogin) : 'never'}</span
          >
        </div>
      </div>
      {#if !admin && !u.banned && !u.deletionRequestedAt}
        <Button variant="outline" onclick={() => (impersonateOpen = true)}
          ><Icon name="eye" /> Impersonate</Button
        >
      {/if}
    </header>

    <section aria-labelledby="owned" class="flex flex-col gap-3">
      <h2 id="owned" class="text-base font-semibold">Businesses they own</h2>
      <ul class="flex flex-col divide-y border-y">
        {#each u.ownedRestaurants as b (b.id)}
          {@const billing = adminBillingView(b.billing)}
          {@const status = businessStatusView(b.status)}
          <li>
            <a
              href="/admin/businesses/{b.id}"
              class="-mx-2 flex min-h-12 items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/60"
            >
              <BusinessMark name={b.name} logo={b.logo} size="sm" />
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-sm font-medium">{b.name}</span>
                <span class="text-xs text-muted-foreground">{businessTypeLabel(b.type)}</span>
              </span>
              <span class="text-sm font-medium">{b.billing.plan}</span>
              <StatusBadge tone={billing.tone} label={billing.label} />
              {#if b.status !== 'active'}<StatusBadge
                  tone={status.tone}
                  label={status.label}
                />{/if}
              <Icon name="chevron-right" size={16} class="text-muted-foreground" />
            </a>
          </li>
        {:else}
          <li class="py-3 text-sm text-muted-foreground">They don’t own a business.</li>
        {/each}
      </ul>
    </section>

    {#if u.businessUsers.length > 0}
      <section aria-labelledby="member" class="flex flex-col gap-3">
        <h2 id="member" class="text-base font-semibold">Member of</h2>
        <ul class="flex flex-col divide-y border-y">
          {#each u.businessUsers as m ((m.business ?? m.restaurant).id)}
            {@const b = m.business ?? m.restaurant}
            <li class="flex items-center gap-3 py-2.5 text-sm">
              <a
                href="/admin/businesses/{b.id}"
                class="inline-flex min-h-11 items-center font-medium hover:underline">{b.name}</a
              >
              <Badge tone="neutral">{m.role.replace(/_/g, ' ')}</Badge>
              {#if m.status !== 'active'}<Badge tone="warning">{m.status}</Badge>{/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section aria-labelledby="sessions" class="flex flex-col gap-3">
      <div class="flex items-center justify-between gap-3">
        <h2 id="sessions" class="text-base font-semibold">Sessions</h2>
        {#if (sessions.data?.length ?? 0) > 0}
          <Button size="sm" variant="outline" onclick={() => (signOutOpen = true)}
            ><Icon name="logout" size={16} /> Sign out everywhere</Button
          >
        {/if}
      </div>
      <ul class="flex flex-col divide-y border-y">
        {#if sessions.data}
          {#each sessions.data as s (s.id)}
            <li class="flex items-center gap-3 py-2.5 text-sm">
              <Icon name="device-unknown" size={16} class="text-muted-foreground" />
              <span class="min-w-0 flex-1 truncate text-muted-foreground"
                >{s.userAgent ?? 'Unknown device'}</span
              >
              <span class="text-xs text-muted-foreground tabular-nums"
                >Signed in {formatDateTime(s.createdAt)}</span
              >
            </li>
          {:else}
            <li class="py-3 text-sm text-muted-foreground">No active sessions.</li>
          {/each}
        {:else}
          {#each [0, 1] as i (i)}<li class="py-3"><Skeleton class="h-4 w-72" /></li>{/each}
        {/if}
      </ul>
    </section>

    <section aria-labelledby="account-actions" class="flex flex-col gap-3">
      <h2 id="account-actions" class="text-base font-semibold">Account</h2>
      <div class="flex flex-col divide-y border-y">
        {#if !u.emailVerified}
          <div class="flex flex-wrap items-center justify-between gap-3 py-4">
            <div class="flex flex-col">
              <p class="text-sm font-medium">Email not verified</p>
              <p class="text-sm text-muted-foreground">
                Mark it verified if you’ve confirmed it another way.
              </p>
            </div>
            <Button
              variant="outline"
              onclick={() => simple('verify-email', 'Email marked verified')}>Mark verified</Button
            >
          </div>
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-3 py-4">
          <div class="flex flex-col">
            <p class="text-sm font-medium">Password reset</p>
            <p class="text-sm text-muted-foreground">
              Emails them a code to set a new password. You never see the password.
            </p>
          </div>
          <Button variant="outline" onclick={() => simple('send-reset-code', 'Reset code sent')}
            >Send reset code</Button
          >
        </div>
        {#if u.twoFactorEnabled}
          <div class="flex flex-wrap items-center justify-between gap-3 py-4">
            <div class="flex flex-col">
              <p class="text-sm font-medium">Two-step verification is on</p>
              <p class="text-sm text-muted-foreground">
                Turn it off only after confirming who they are, e.g. they lost their phone.
              </p>
            </div>
            <Button
              variant="outline"
              onclick={() => simple('disable-2fa', 'Two-step verification turned off')}
              >Turn off 2FA</Button
            >
          </div>
        {/if}
        <div class="flex flex-wrap items-center justify-between gap-3 py-4">
          <div class="flex flex-col">
            <p class="text-sm font-medium">Platform role: {roleLabel(u.role)}</p>
            <p class="text-sm text-muted-foreground">
              {admin
                ? 'A super admin can use this console. You can’t change your own role, or remove the last super admin.'
                : 'Granting super admin asks for a code from your authenticator app.'}
            </p>
          </div>
          <Button variant="outline" onclick={() => (roleOpen = true)}
            >{admin ? 'Make a regular user' : 'Make super admin'}</Button
          >
        </div>
        {#if !admin}
          <div class="flex flex-wrap items-center justify-between gap-3 py-4">
            <div class="flex flex-col">
              <p class="text-sm font-medium">{u.banned ? 'Banned' : 'Ban'}</p>
              <p class="text-sm text-muted-foreground">
                {u.banned
                  ? `${u.banReason ?? 'No reason given'}${u.banExpires ? ` · until ${formatDateTime(u.banExpires)}` : ' · permanent'}`
                  : 'Signs them out everywhere and blocks sign-in. Their businesses keep running.'}
              </p>
            </div>
            {#if u.banned}
              <Button variant="outline" onclick={() => simple('unban', 'Ban lifted')}
                >Lift ban</Button
              >
            {:else}
              <Button variant="destructive" onclick={() => (banOpen = true)}>Ban</Button>
            {/if}
          </div>
          <div class="flex flex-wrap items-center justify-between gap-3 py-4">
            <div class="flex flex-col">
              <p class="text-sm font-medium">Delete account</p>
              <p class="text-sm text-muted-foreground">
                {u.ownedRestaurants.length > 0 || u.paidSubscriptions > 0
                  ? `Not possible yet: they own ${u.ownedRestaurants.length} ${u.ownedRestaurants.length === 1 ? 'business' : 'businesses'} and pay for ${u.paidSubscriptions} ${u.paidSubscriptions === 1 ? 'plan' : 'plans'}. Transfer and cancel those first.`
                  : 'Anonymises the account: sign-in, sessions and memberships go; orders and audit history keep an id.'}
              </p>
            </div>
            <Button
              variant="destructive"
              disabled={u.ownedRestaurants.length > 0 || u.paidSubscriptions > 0}
              onclick={() => (deleteOpen = true)}><Icon name="trash" size={16} /> Delete</Button
            >
          </div>
        {/if}
      </div>
    </section>

    <ConfirmDialog
      bind:open={banOpen}
      title="Ban {u.name || u.email}?"
      description="They’re signed out everywhere and can’t sign in until the ban ends."
      confirmLabel="Ban"
      tone="destructive"
      onConfirm={ban}
    >
      <div class="flex flex-col gap-4">
        <Field.Root required>
          <Field.Label>Reason</Field.Label>
          <Textarea bind:value={banReason} rows={2} maxlength={500} />
        </Field.Root>
        <Field.Root class="max-w-48">
          <Field.Label>For</Field.Label>
          <Select
            options={BAN_DURATIONS.map((d) => ({ value: d.value, label: d.label }))}
            value={banFor}
            onValueChange={(v) => (banFor = v)}
          />
        </Field.Root>
      </div>
    </ConfirmDialog>

    <ConfirmDialog
      bind:open={roleOpen}
      title={admin ? 'Make a regular user?' : 'Make super admin?'}
      description={admin
        ? 'They lose the admin console at once; their sessions are signed out.'
        : 'They can use this console, including billing, impersonation and maintenance. Their sessions are signed out so the role applies at once.'}
      confirmLabel={admin ? 'Remove super admin' : 'Grant super admin'}
      tone={admin ? 'destructive' : 'primary'}
      onConfirm={() => changeRole(admin ? 'user' : 'super_admin')}
    >
      <Field.Root required>
        <Field.Label>Reason</Field.Label>
        <Textarea bind:value={roleReason} rows={2} maxlength={500} />
      </Field.Root>
    </ConfirmDialog>

    <ConfirmDialog
      bind:open={signOutOpen}
      title="Sign out everywhere?"
      description="Every session of this user ends now; they’ll need to sign in again."
      confirmLabel="Sign out"
      onConfirm={async () => {
        await revokeAdminUserSessions(client, id);
        await refresh();
        toast.success('Signed out everywhere');
      }}
    />

    <ConfirmDialog
      bind:open={deleteOpen}
      title="Delete {u.name || u.email}?"
      description="This can’t be undone. The account is anonymised: name, email and sign-in methods go."
      confirmLabel="Delete account"
      tone="destructive"
      onConfirm={remove}
    />

    <ImpersonateDialog
      bind:open={impersonateOpen}
      {client}
      user={{ id: u.id, name: u.name, email: u.email }}
    />
  {/if}
</div>
