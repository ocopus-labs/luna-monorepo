<script lang="ts">
  import {
    ADMIN_PAGE_SIZE,
    adminConsoleKeys,
    adminExportPath,
    fetchAdminUsers,
    type AdminUserList,
    type AdminUserQuery,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Select,
    actionsColumn,
    countColumn,
    createDataTable,
    textColumn,
  } from '@ocopus/ui';
  import { dateOrDash } from '$lib/admin/format';
  import AdminFilters from '$lib/admin/list/AdminFilters.svelte';
  import {
    exportFilters,
    listFreshness,
    listMeta,
    updatedWords,
  } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa04 Users (platform-admin §15.1; UI-4g List): every account with its
   * platform role, ban, 2FA and email state, newest sign-ups first. The
   * server sorts, filters and pages (role, banned, 2FA, verified, signed up
   * in an IST range, search over name, email or id); export streams the
   * filtered list. A row opens pa05.
   */
  type Row = AdminUserList['data'][number];
  const env = publicEnv();
  const client = browserStaffClient();

  const FLAGS = ['true', 'false'] as const;
  const list = new AdminList({
    facets: {
      role: ['user', 'super_admin'],
      banned: FLAGS,
      twoFactor: FLAGS,
      emailVerified: FLAGS,
    },
    sortKeys: ['createdAt', 'updatedAt', 'name', 'email'],
    defaultSort: 'createdAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.params as AdminUserQuery);

  const result = createQuery(() => ({
    queryKey: adminConsoleKeys.users(query),
    queryFn: () => fetchAdminUsers(client, query),
    ...listFreshness,
    placeholderData: (previous: AdminUserList | undefined) => previous,
  }));
  $effect(() => {
    if (result.data && !result.isPlaceholderData) list.remember(result.data.asOf);
  });
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
  );
  const updated = updatedWords(() => result.dataUpdatedAt);
  const metaLine = $derived(
    listMeta({
      total: result.data?.total,
      noun: ['user', 'users'],
      filtered: list.view.activeFilters > 0,
      updated: updated.words,
    }),
  );
  function refresh() {
    list.release();
    void result.refetch();
  }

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
  const verifiedOptions = [
    { value: ALL, label: 'Any email' },
    { value: 'true', label: 'Email verified' },
    { value: 'false', label: 'Email not verified' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  const rows = $derived(result.data?.data ?? []);

  /** Exceptions only: banned, unverified email, super admin. A normal account says nothing. */
  const statusTag = (u: Row) =>
    u.banned ? 'Banned' : !u.emailVerified ? 'Email not verified' : null;
  const sortable = (id: string) => ({
    enableSorting: list.sortable(id),
    sortDescFirst: id === 'createdAt',
  });

  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    getRowId: (u) => u.id,
    mode: 'server',
    features: { sorting: true, pagination: { pageSizes: [ADMIN_PAGE_SIZE] } },
    ...list.table(ADMIN_PAGE_SIZE),
    columns: [
      textColumn<Row>({
        id: 'name',
        header: 'User',
        value: (u) => u.name || u.email,
        sub: (u) => (u.name ? u.email : null),
        tag: statusTag,
        primary: true,
        def: { ...sortable('name'), size: 320 },
      }),
      textColumn<Row>({
        id: 'access',
        header: 'Access',
        value: (u) => (u.role === 'super_admin' ? 'Super admin' : 'User'),
        sub: (u) => (u.twoFactorEnabled ? '2FA on' : '2FA off'),
        def: { enableSorting: false, size: 140 },
      }),
      countColumn<Row>({
        id: 'owns',
        header: 'Owns',
        count: (u) => u._count.ownedRestaurants,
        def: { enableSorting: false, size: 96 },
      }),
      countColumn<Row>({
        id: 'memberOf',
        header: 'Member of',
        count: (u) => u._count.businessUsers,
        def: { enableSorting: false, size: 110 },
      }),
      textColumn<Row>({
        id: 'createdAt',
        header: 'Joined',
        value: (u) => dateOrDash(u.createdAt),
        def: { ...sortable('createdAt'), size: 130 },
      }),
      actionsColumn<Row>({
        label: (u) => u.name || u.email,
        actions: (u) => [{ label: 'Open user', href: `/admin/users/${u.id}` }],
      }),
    ],
  });

  const exportHref = $derived(adminExportPath('users', exportFilters(list.filterParams)));
</script>

<svelte:head><title>Users · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title="Users"
    description="Every account on the platform. Business roles live on each business; here an account is a user or a super admin."
  >
    {#snippet meta()}{metaLine}{/snippet}
    {#snippet actions()}
      <Button variant="outline" href={exportHref} download
        ><Icon name="download" size={16} /> Export CSV</Button
      >
    {/snippet}
  </PageHeader>

  <div class="flex flex-col gap-4">
    <AdminFilters
      {list}
      label="Search users"
      searchPlaceholder="Name, email or id"
      dateLabel="Joined"
      fetching={result.isFetching}
      onRefresh={refresh}
    >
      {#snippet filters()}
        <Select
          class="w-36"
          aria-label="Role"
          options={roleOptions}
          value={facet('role')}
          onValueChange={(v) => list.set({ role: v || null })}
        />
        <Select
          class="w-36"
          aria-label="Banned"
          options={bannedOptions}
          value={facet('banned')}
          onValueChange={(v) => list.set({ banned: v || null })}
        />
        <Select
          class="w-32"
          aria-label="Two-step verification"
          options={twoFactorOptions}
          value={facet('twoFactor')}
          onValueChange={(v) => list.set({ twoFactor: v || null })}
        />
        <Select
          class="w-44"
          aria-label="Email"
          options={verifiedOptions}
          value={facet('emailVerified')}
          onValueChange={(v) => list.set({ emailVerified: v || null })}
        />
      {/snippet}
    </AdminFilters>

    <DataTable
      {model}
      label="Users"
      status={tableStatus(section.current.status)}
      errorMessage="Couldn’t load the users. Nothing was changed."
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
      rowHref={(u) => `/admin/users/${u.id}`}
      rowLabel={(u) => u.name || u.email}
      stickyFirstColumn
      skeletonRows={10}
      class={result.isFetching && !result.isPending ? 'opacity-70 transition-opacity' : ''}
    >
      {#snippet empty()}
        {#if list.view.activeFilters > 0}
          <PageEmpty
            kind="filtered"
            title="No users match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {:else}
          <PageEmpty
            kind="first-run"
            icon="team"
            title="No users yet"
            description="Accounts appear here as soon as someone signs up."
          />
        {/if}
      {/snippet}
    </DataTable>
  </div>
</div>
