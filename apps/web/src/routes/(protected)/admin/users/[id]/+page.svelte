<script lang="ts">
  import {
    BAN_DURATIONS,
    adminBillingView,
    adminConsoleKeys,
    adminUserAction,
    banAdminUser,
    deleteAdminUser,
    describeUserAgent,
    fetchAdminUser,
    fetchAdminUserSessions,
    formatDateTime,
    revokeAdminUserSessions,
    setAdminUserRole,
    toPresentedError,
    UserInputError,
    type AdminUserDetail,
    type AdminUserSession,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    DataTable,
    DropdownMenu,
    ErrorState,
    FactList,
    Field,
    Icon,
    IconButton,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    SettingRow,
    SettingsGroup,
    Textarea,
    createDataTable,
    textColumn,
    toast,
    type Fact,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import ImpersonateDialog from '$lib/admin/ImpersonateDialog.svelte';
  import { businessStatusView, businessTypeLabel, dateOrDash, roleLabel } from '$lib/admin/format';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { roleLabel as businessRoleLabel } from '$lib/team/format';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa05 User detail (platform-admin §15.1; UI-4g Detail): who they are,
   * the businesses they own (each with its own plan) and belong to, their
   * sessions as devices in words, and the account actions: verify email,
   * send a reset code, turn off 2FA, ban (timed, ≤ 1 year), role (granting
   * super admin asks for a code), impersonate, delete (refused while they
   * own or pay for anything).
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

  type Owned = AdminUserDetail['ownedRestaurants'][number];
  interface Member {
    id: string;
    name: string;
    role: string;
    status: string;
  }

  const facts = $derived.by((): Fact[] => {
    const u = detail.data;
    if (!u) return [];
    return [
      {
        id: 'email',
        label: 'Email',
        value: u.emailVerified ? 'Verified' : 'Not verified',
        sub: u.email,
        tone: u.emailVerified ? 'default' : 'warning',
      },
      { id: '2fa', label: 'Two-step verification', value: u.twoFactorEnabled ? 'On' : 'Off' },
      { id: 'role', label: 'Platform role', value: roleLabel(u.role) },
      { id: 'joined', label: 'Joined', value: dateOrDash(u.createdAt) },
      {
        id: 'last',
        label: 'Last sign-in',
        value: u.lastLogin ? formatDateTime(u.lastLogin) : 'Never',
      },
      ...(u.banned
        ? [
            {
              id: 'ban',
              label: 'Banned',
              value: u.banExpires ? `Until ${formatDateTime(u.banExpires)}` : 'Permanent',
              sub: u.banReason ?? 'No reason given',
              tone: 'destructive' as const,
            },
          ]
        : []),
    ];
  });

  /** Why the account can't be deleted yet, or null when it can. */
  const deleteBlocked = $derived.by(() => {
    const u = detail.data;
    if (!u || (u.ownedRestaurants.length === 0 && u.paidSubscriptions === 0)) return null;
    const own = u.ownedRestaurants.length;
    const paid = u.paidSubscriptions;
    const parts = [
      own > 0 ? `own ${own} ${own === 1 ? 'business' : 'businesses'}` : null,
      paid > 0 ? `pay for ${paid} ${paid === 1 ? 'plan' : 'plans'}` : null,
    ].filter(Boolean);
    return `They ${parts.join(' and ')}: transfer${own > 0 && paid > 0 ? ' and cancel' : paid > 0 ? ' or cancel' : ''} ${own + paid === 1 ? 'it' : 'those'} first.`;
  });

  const owned = $derived(detail.data?.ownedRestaurants ?? []);
  const ownedModel = createDataTable<Owned>({
    get data() {
      return owned;
    },
    getRowId: (b) => b.id,
    columns: [
      textColumn<Owned>({
        id: 'name',
        header: 'Business',
        value: (b) => b.name,
        sub: (b) => businessTypeLabel(b.type),
        tag: (b) => (b.status === 'active' ? null : businessStatusView(b.status).label),
        primary: true,
        def: { size: 320 },
      }),
      textColumn<Owned>({
        id: 'plan',
        header: 'Plan',
        value: (b) => b.billing.plan,
        sub: (b) => {
          const v = adminBillingView(b.billing);
          return v.label === b.billing.plan ? null : v.label === 'Active' ? 'Paying' : v.label;
        },
        def: { size: 200 },
      }),
    ],
  });

  const members = $derived(
    (detail.data?.businessUsers ?? []).map((m): Member => {
      const b = m.business ?? m.restaurant;
      return { id: b.id, name: b.name, role: m.role, status: m.status };
    }),
  );
  const statusWords = (r: string) =>
    r.charAt(0).toUpperCase() + r.slice(1).toLowerCase().replace(/_/g, ' ');
  const memberModel = createDataTable<Member>({
    get data() {
      return members;
    },
    getRowId: (m) => m.id,
    columns: [
      textColumn<Member>({
        id: 'name',
        header: 'Business',
        value: (m) => m.name,
        tag: (m) => (m.status === 'active' ? null : statusWords(m.status)),
        primary: true,
        def: { size: 320 },
      }),
      textColumn<Member>({
        id: 'role',
        header: 'Role',
        value: (m) => businessRoleLabel(m.role),
        def: { size: 200 },
      }),
    ],
  });

  /** "Chrome on Windows"; a script's user agent ("node", "undici") reads as one. */
  function deviceWords(ua: string | null): string {
    if (ua && /^(node|undici|curl|axios|python|okhttp|go-http)/i.test(ua.trim())) {
      return 'Script or API client';
    }
    return describeUserAgent(ua).label;
  }
  const sessionRows = $derived(sessions.data ?? []);
  const sessionModel = createDataTable<AdminUserSession>({
    get data() {
      return sessionRows;
    },
    getRowId: (s) => s.id,
    // Newest first from the API; ten at a time so a busy account doesn't bury the actions.
    features: { pagination: { pageSizes: [10] } },
    columns: [
      textColumn<AdminUserSession>({
        id: 'device',
        header: 'Device',
        value: (s) => deviceWords(s.userAgent),
        tag: (s) => (s.impersonatedBy ? 'Support session' : null),
        primary: true,
        def: { size: 320 },
      }),
      textColumn<AdminUserSession>({
        id: 'signedIn',
        header: 'Signed in',
        value: (s) => formatDateTime(s.createdAt),
        def: { size: 200 },
      }),
      textColumn<AdminUserSession>({
        id: 'expires',
        header: 'Ends',
        value: (s) => formatDateTime(s.expiresAt),
        def: { size: 200 },
      }),
    ],
  });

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
  {#if section.current.status === 'loading'}
    <PageHeader title="User" back={{ href: '/admin/users', label: 'Users' }} />
    <FactList label="About this user" facts={[]} loading skeleton={5} />
  {:else if section.current.status === 'error'}
    <PageHeader title="User" back={{ href: '/admin/users', label: 'Users' }} />
    <ErrorState
      level={2}
      title="Couldn’t load this user"
      message="{section.current.error.message} Nothing about the account was changed."
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    />
  {:else if detail.data}
    {@const u = detail.data}
    {@const admin = u.role === 'super_admin'}
    {@const cannotDelete = u.ownedRestaurants.length > 0 || u.paidSubscriptions > 0}
    <PageHeader title={u.name || u.email} back={{ href: '/admin/users', label: 'Users' }}>
      {#snippet status()}
        {#if u.banned}<Badge tone="destructive">Banned</Badge>
        {:else if admin}<Badge tone="info">Super admin</Badge>{/if}
      {/snippet}
      {#snippet meta()}{u.name ? u.email : 'No name set'}{/snippet}
      {#snippet actions()}
        {#if !admin && !u.banned && !u.deletionRequestedAt}
          <Button variant="outline" onclick={() => (impersonateOpen = true)}
            ><Icon name="eye" size={16} /> Impersonate</Button
          >
        {/if}
        {#if !admin}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <IconButton {...props} icon="more" label="More actions" variant="outline" />
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {#if u.banned}
                <DropdownMenu.Item onSelect={() => simple('unban', 'Ban lifted')}
                  ><Icon name="reactivate" size={16} /> Lift ban</DropdownMenu.Item
                >
              {/if}
              <DropdownMenu.Separator />
              {#if !u.banned}
                <DropdownMenu.Item variant="destructive" onSelect={() => (banOpen = true)}
                  ><Icon name="suspend" size={16} /> Ban</DropdownMenu.Item
                >
              {/if}
              <DropdownMenu.Item
                variant="destructive"
                disabled={cannotDelete}
                onSelect={() => (deleteOpen = true)}
                ><Icon name="trash" size={16} /> Delete account</DropdownMenu.Item
              >
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
      {/snippet}
    </PageHeader>

    <FactList label="About this user" {facts} />
    {#if !admin && deleteBlocked}
      <p class="-mt-4 text-xs text-muted-foreground">Can’t be deleted yet. {deleteBlocked}</p>
    {/if}

    <Section
      title="Businesses they own"
      count={u.ownedRestaurants.length || null}
      description="Each business has its own plan and billing."
    >
      <DataTable
        model={ownedModel}
        label="Businesses they own"
        rowHref={(b) => `/admin/businesses/${b.id}`}
        rowLabel={(b) => b.name}
        stickyFirstColumn
      >
        {#snippet empty()}
          <PageEmpty kind="first-run" level={3} title="They don’t own a business" />
        {/snippet}
      </DataTable>
    </Section>

    {#if u.businessUsers.length > 0}
      <Section title="Member of" count={u.businessUsers.length}>
        <DataTable
          model={memberModel}
          label="Businesses they belong to"
          rowHref={(m) => `/admin/businesses/${m.id}`}
          rowLabel={(m) => m.name}
          stickyFirstColumn
        />
      </Section>
    {/if}

    <Section
      title="Sessions"
      count={sessions.data?.length || null}
      description="Where they are signed in now."
    >
      {#snippet actions()}
        {#if (sessions.data?.length ?? 0) > 0}
          <Button size="sm" variant="outline" onclick={() => (signOutOpen = true)}
            ><Icon name="logout" size={16} /> Sign out everywhere</Button
          >
        {/if}
      {/snippet}
      <DataTable
        model={sessionModel}
        label="Sessions"
        status={sessions.isPending ? 'loading' : sessions.isError ? 'error' : 'data'}
        errorMessage="Couldn’t load the sessions."
        onRetry={() => sessions.refetch()}
        retrying={sessions.isFetching}
        skeletonRows={2}
      >
        {#snippet empty()}
          <PageEmpty kind="first-run" level={3} title="Not signed in anywhere" />
        {/snippet}
      </DataTable>
    </Section>

    <SettingsGroup
      title="Account"
      description="Changes take effect at once and are written to the audit log."
    >
      {#if !u.emailVerified}
        <SettingRow
          label="Email not verified"
          description="Mark it verified if you’ve confirmed it another way."
        >
          {#snippet control()}
            <Button
              variant="outline"
              onclick={() => simple('verify-email', 'Email marked verified')}>Mark verified</Button
            >
          {/snippet}
        </SettingRow>
      {/if}
      <SettingRow
        label="Password reset"
        description="Emails them a code to set a new password. You never see the password."
      >
        {#snippet control()}
          <Button variant="outline" onclick={() => simple('send-reset-code', 'Reset code sent')}
            >Send reset code</Button
          >
        {/snippet}
      </SettingRow>
      {#if u.twoFactorEnabled}
        <SettingRow
          label="Two-step verification is on"
          description="Turn it off only after confirming who they are, for example when they lost their phone."
        >
          {#snippet control()}
            <Button
              variant="outline"
              onclick={() => simple('disable-2fa', 'Two-step verification turned off')}
              >Turn off 2FA</Button
            >
          {/snippet}
        </SettingRow>
      {/if}
      <SettingRow
        label="Platform role: {roleLabel(u.role)}"
        description={admin
          ? 'A super admin can use this console. You can’t change your own role, or remove the last super admin.'
          : 'Granting super admin asks for a code from your authenticator app.'}
      >
        {#snippet control()}
          <Button variant="outline" onclick={() => (roleOpen = true)}
            >{admin ? 'Make a regular user' : 'Make super admin'}</Button
          >
        {/snippet}
      </SettingRow>
    </SettingsGroup>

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
      description="This can’t be undone. The account is anonymised: sign-in, sessions and memberships go; orders and audit history keep an id. An account that owns a business or pays for a plan can’t be deleted until those are transferred and cancelled."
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
