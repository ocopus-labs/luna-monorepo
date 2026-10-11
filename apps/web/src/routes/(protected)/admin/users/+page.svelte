<script lang="ts">
  import {
    adminConsoleKeys,
    adminExportPath,
    fetchAdminUsers,
    type AdminUserQuery,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { Badge, Button, ErrorState, Field, Icon, Select, StatusBadge, Table } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { dateOrDash, roleLabel } from '$lib/admin/format';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import { exportFilters, listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa04 Users (platform-admin §15.1): every account with its platform
   * role, ban, 2FA and email state, newest sign-ups first. The server sorts,
   * filters and pages (role, banned, 2FA, verified, signed up in an IST
   * range, search over name, email or id); export streams the filtered
   * list. A row opens pa05.
   */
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
    placeholderData: (previous) => previous,
  }));
  $effect(() => {
    if (result.data && !result.isPlaceholderData) list.remember(result.data.asOf);
  });
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.data.length === 0 }),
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
    { value: ALL, label: 'Verified or not' },
    { value: 'true', label: 'Verified' },
    { value: 'false', label: 'Unverified' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  const exportHref = $derived(adminExportPath('users', exportFilters(list.filterParams)));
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

  <ListToolbar
    {list}
    label="Filter users"
    searchPlaceholder="Name, email or id"
    dateLabel="Joined"
    total={result.data?.total}
    noun={['user', 'users']}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={refresh}
  >
    {#snippet filters()}
      <Field.Root class="w-36">
        <Field.Label>Role</Field.Label>
        <Select
          options={roleOptions}
          value={facet('role')}
          onValueChange={(v) => list.set({ role: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-36">
        <Field.Label>Banned</Field.Label>
        <Select
          options={bannedOptions}
          value={facet('banned')}
          onValueChange={(v) => list.set({ banned: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-32">
        <Field.Label>2FA</Field.Label>
        <Select
          options={twoFactorOptions}
          value={facet('twoFactor')}
          onValueChange={(v) => list.set({ twoFactor: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-36">
        <Field.Label>Email</Field.Label>
        <Select
          options={verifiedOptions}
          value={facet('emailVerified')}
          onValueChange={(v) => list.set({ emailVerified: v || null })}
        />
      </Field.Root>
    {/snippet}
  </ListToolbar>

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading users"
      headers={['User', 'Role', '2FA', 'Owns', 'Member of', 'Status', 'Joined']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the users"
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty {list} icon="team" title="No users yet" />
  {:else if result.data}
    {@const data = result.data}
    <Table.Root
      label="Users, page {data.page} of {Math.max(1, data.totalPages)}"
      rowNavigation
      class={result.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <SortHead {list} key="name" label="User" first="asc" />
          <Table.Head>Role</Table.Head>
          <Table.Head>2FA</Table.Head>
          <Table.Head numeric>Owns</Table.Head>
          <Table.Head numeric>Member of</Table.Head>
          <Table.Head>Status</Table.Head>
          <SortHead {list} key="createdAt" label="Joined" />
        </tr>
      </Table.Header>
      <Table.Body>
        {#each data.data as u (u.id)}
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
    <Pager page={data.page} totalPages={data.totalPages} onPage={(p) => list.setPage(p)} />
  {/if}
</div>
