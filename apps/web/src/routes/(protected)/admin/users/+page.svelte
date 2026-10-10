<script lang="ts">
  import {
    adminConsoleKeys,
    adminExportPath,
    fetchAdminUsers,
    type AdminUserQuery,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Input,
    Select,
    StatusBadge,
    Table,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { dateOrDash, roleLabel } from '$lib/admin/format';
  import { pageParam, setUrlParams } from '$lib/admin/url';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa04 Users (platform-admin §15.1): every account with its platform
   * role, ban and 2FA state; filters role, banned, 2FA and a search; export
   * streams the filtered list. A row opens pa05.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const query = $derived.by((): AdminUserQuery => {
    const p = page.url.searchParams;
    return {
      page: pageParam(page.url),
      role: p.get('role'),
      banned: p.get('banned'),
      twoFactor: p.get('2fa'),
      search: p.get('q'),
    };
  });
  const list = createQuery(() => ({
    queryKey: adminConsoleKeys.users(query),
    queryFn: () => fetchAdminUsers(client, query),
    staleTime: 0,
    placeholderData: (previous) => previous,
  }));
  const section = sectionState(
    () => list,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );

  const ALL = '';
  const roleOptions = [
    { value: ALL, label: 'Any role' },
    { value: 'super_admin', label: 'Super admin' },
    { value: 'user', label: 'User' },
  ];
  const bannedOptions = [
    { value: ALL, label: 'Banned or not' },
    { value: 'true', label: 'Banned' },
    { value: 'false', label: 'Not banned' },
  ];
  const twoFactorOptions = [
    { value: ALL, label: 'Any 2FA' },
    { value: 'true', label: '2FA on' },
    { value: 'false', label: '2FA off' },
  ];

  const set = (next: Record<string, string | null>, keepPage = false) =>
    setUrlParams(page.url, next, keepPage);
  let search = $state(page.url.searchParams.get('q') ?? '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    search = value;
    clearTimeout(timer);
    timer = setTimeout(() => set({ q: value.trim() || null }), 300);
  }
  const filtered = $derived(!!(query.role || query.banned || query.twoFactor || query.search));
  const exportHref = $derived(
    adminExportPath('users', {
      role: query.role,
      banned: query.banned,
      twoFactor: query.twoFactor,
      search: query.search,
    }),
  );
</script>

<svelte:head><title>Users · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Users"
    lead="Every account on the platform. Business roles live on each business; the platform role is user or super admin."
  >
    {#snippet actions()}
      <Button variant="outline" href={exportHref} download
        ><Icon name="download" /> Export CSV</Button
      >
    {/snippet}
  </PageHeader>

  <div class="flex flex-wrap items-end gap-3 pb-5" role="search" aria-label="Filter users">
    <Field.Root class="w-full max-w-xs">
      <Field.Label>Search</Field.Label>
      <Input
        type="search"
        value={search}
        placeholder="Name or email"
        oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
      />
    </Field.Root>
    <Field.Root class="w-40">
      <Field.Label>Role</Field.Label>
      <Select
        options={roleOptions}
        value={query.role ?? ALL}
        onValueChange={(v) => set({ role: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-40">
      <Field.Label>Banned</Field.Label>
      <Select
        options={bannedOptions}
        value={query.banned ?? ALL}
        onValueChange={(v) => set({ banned: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-36">
      <Field.Label>2FA</Field.Label>
      <Select
        options={twoFactorOptions}
        value={query.twoFactor ?? ALL}
        onValueChange={(v) => set({ '2fa': v || null })}
      />
    </Field.Root>
    {#if filtered}
      <Button
        variant="ghost"
        onclick={() => {
          search = '';
          set({ q: null, role: null, banned: null, '2fa': null });
        }}>Clear filters</Button
      >
    {/if}
  </div>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading users"
      headers={['User', 'Role', '2FA', 'Businesses', 'Status', 'Joined']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the users"
      message={section.current.error.message}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <EmptyState
      align="start"
      level={2}
      icon="team"
      title={filtered ? 'No users match' : 'No users yet'}
      description={filtered ? 'Try other filters, or clear the search.' : undefined}
    />
  {:else if list.data}
    {@const result = list.data}
    <Table.Root
      label="Users, page {result.page} of {Math.max(1, result.totalPages)}"
      rowNavigation
      class={list.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head>User</Table.Head>
          <Table.Head>Role</Table.Head>
          <Table.Head>2FA</Table.Head>
          <Table.Head numeric>Owns</Table.Head>
          <Table.Head numeric>Member of</Table.Head>
          <Table.Head>Status</Table.Head>
          <Table.Head>Joined</Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {#each result.data as u (u.id)}
          <Table.Row>
            <Table.Cell class="h-14 py-2">
              <div class="flex flex-col items-start">
                <a
                  href="/admin/users/{u.id}"
                  class="inline-flex min-h-11 items-center text-sm font-medium text-foreground hover:underline"
                  data-row-primary>{u.name || u.email}</a
                >
                {#if u.name}<span class="text-xs text-muted-foreground">{u.email}</span>{/if}
              </div>
            </Table.Cell>
            <Table.Cell>
              {#if u.role === 'super_admin'}<Badge tone="info">Super admin</Badge>{:else}<span
                  class="text-sm text-muted-foreground">{roleLabel(u.role)}</span
                >{/if}
            </Table.Cell>
            <Table.Cell class="text-sm"
              >{#if u.twoFactorEnabled}<span class="inline-flex items-center gap-1"
                  ><Icon name="check" size={16} class="text-success" /> On</span
                >{:else}<span class="text-muted-foreground">Off</span>{/if}</Table.Cell
            >
            <Table.Cell numeric class="text-sm tabular-nums">{u._count.ownedRestaurants}</Table.Cell
            >
            <Table.Cell numeric class="text-sm tabular-nums">{u._count.businessUsers}</Table.Cell>
            <Table.Cell>
              {#if u.banned}<StatusBadge
                  tone="destructive"
                  label="Banned"
                />{:else if !u.emailVerified}<StatusBadge
                  tone="warning"
                  label="Unverified"
                />{:else}<StatusBadge tone="success" label="Active" />{/if}
            </Table.Cell>
            <Table.Cell class="text-sm text-muted-foreground tabular-nums"
              >{dateOrDash(u.createdAt)}</Table.Cell
            >
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
    <Pager
      page={result.page}
      totalPages={result.totalPages}
      total={result.total}
      noun={['user', 'users']}
      onPage={(p) => set({ page: String(p) }, true)}
    />
  {/if}
</div>
