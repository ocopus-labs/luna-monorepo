<script lang="ts">
  import {
    ANNOUNCEMENT_TARGET_LABEL,
    ANNOUNCEMENT_TYPE_OPTIONS,
    adminRevenueKeys,
    announcementState,
    deleteAnnouncement,
    fetchAnnouncements,
    formatDateTime,
    invalidateAdmin,
    toPresentedError,
    toggleAnnouncement,
    type AdminAnnouncementListParams,
    type Announcement,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Field,
    Icon,
    IconButton,
    Select,
    StatusBadge,
    Table,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import AnnouncementEditor from '$lib/admin/AnnouncementEditor.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { dateOrDash } from '$lib/admin/format';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa16 Announcements (platform-admin §11, PRD 18 ADM-FR-25): in-app
   * notices to everyone, business owners, or managers and staff (targeting
   * reads each person's business roles, BE-PA-33). No email broadcast
   * (D18). Newest first; the server filters by type, audience, state,
   * created day (IST) and title. Every change is audited and followed by a
   * re-read of every admin list.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const list = new AdminList({
    facets: {
      type: ANNOUNCEMENT_TYPE_OPTIONS.map((o) => o.value),
      target: Object.keys(ANNOUNCEMENT_TARGET_LABEL),
      state: ['live', 'scheduled', 'expired', 'off'],
    },
    sortKeys: ['createdAt', 'publishAt', 'expiresAt'],
    defaultSort: 'createdAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.params as AdminAnnouncementListParams);

  const result = createQuery(() => ({
    queryKey: adminRevenueKeys.announcements(query),
    queryFn: () => fetchAnnouncements(client, query),
    ...listFreshness,
    placeholderData: (previous) => previous,
  }));
  $effect(() => {
    if (result.data && !result.isPlaceholderData) list.remember(result.data.asOf);
  });
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (d) => d.data.length === 0 }),
  );
  function reread() {
    list.release();
    void result.refetch();
  }

  const ALL = '';
  const typeOptions = [{ value: ALL, label: 'Any type' }, ...ANNOUNCEMENT_TYPE_OPTIONS];
  const audienceOptions = [
    { value: ALL, label: 'Any audience' },
    ...Object.entries(ANNOUNCEMENT_TARGET_LABEL).map(([value, label]) => ({ value, label })),
  ];
  const stateOptions = [
    { value: ALL, label: 'Any state' },
    { value: 'live', label: 'Live' },
    { value: 'scheduled', label: 'Scheduled' },
    { value: 'expired', label: 'Ended' },
    { value: 'off', label: 'Unpublished' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  const STATE = {
    draft: { label: 'Unpublished', tone: 'neutral' },
    scheduled: { label: 'Scheduled', tone: 'info' },
    live: { label: 'Live', tone: 'success' },
    ended: { label: 'Ended', tone: 'neutral' },
  } as const;
  const TYPE_ICON = {
    info: 'info',
    warning: 'warning',
    critical: 'error',
    maintenance: 'maintenance',
  } as const;
  const TYPE_TONE: Record<string, string> = {
    info: 'text-info',
    warning: 'text-warning',
    critical: 'text-destructive',
    maintenance: 'text-warning',
  };

  let editorOpen = $state(false);
  let editing = $state<Announcement | null>(null);
  function edit(a: Announcement | null) {
    editing = a;
    editorOpen = true;
  }
  // An announcement change also adds an audit row: every admin list re-reads.
  const refresh = () => invalidateAdmin(queryClient);

  async function toggle(a: Announcement) {
    try {
      const next = await toggleAnnouncement(client, a.id);
      toast.success(next.isActive ? 'Published' : 'Unpublished', { description: a.title });
      await refresh();
    } catch (error) {
      toast.error('Couldn’t change it', { description: toPresentedError(error).message });
    }
  }

  let removing = $state<Announcement | null>(null);
  let removeOpen = $state(false);
  async function remove() {
    if (!removing) return;
    await deleteAnnouncement(client, removing.id);
    toast.success('Announcement deleted');
    await refresh();
  }

  const windowText = (a: Announcement) => {
    const s = a.publishAt ? formatDateTime(a.publishAt) : 'Now';
    const e = a.expiresAt ? formatDateTime(a.expiresAt) : 'no end';
    return `${s} → ${e}`;
  };
</script>

<svelte:head><title>Announcements · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Announcements"
  lead="In-app notices for everyone, business owners, or managers and staff. People can dismiss them; nothing is emailed."
>
  {#snippet actions()}
    <Button onclick={() => edit(null)}><Icon name="plus" size={16} /> New announcement</Button>
  {/snippet}
</PageHeader>

<ListToolbar
  {list}
  label="Filter announcements"
  searchPlaceholder="Title"
  dateLabel="Created"
  total={result.data?.total}
  noun={['announcement', 'announcements']}
  updatedAt={result.dataUpdatedAt}
  fetching={result.isFetching}
  onRefresh={reread}
>
  {#snippet filters()}
    <Field.Root class="w-36">
      <Field.Label>State</Field.Label>
      <Select
        options={stateOptions}
        value={facet('state')}
        onValueChange={(v) => list.set({ state: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-40">
      <Field.Label>Type</Field.Label>
      <Select
        options={typeOptions}
        value={facet('type')}
        onValueChange={(v) => list.set({ type: v || null })}
      />
    </Field.Root>
    <Field.Root class="w-48">
      <Field.Label>Audience</Field.Label>
      <Select
        options={audienceOptions}
        value={facet('target')}
        onValueChange={(v) => list.set({ target: v || null })}
      />
    </Field.Root>
  {/snippet}
</ListToolbar>

{#if section.current.status === 'loading'}
  <TableSkeleton
    label="Loading announcements"
    headers={['Announcement', 'Audience', 'Status', 'Showing', 'Dismissed', 'Created', '']}
    rows={5}
  />
{:else if section.current.status === 'error'}
  <ErrorState
    level={2}
    title="Couldn’t load the announcements"
    message={section.current.error.message}
    onRetry={() => result.refetch()}
    retrying={result.isFetching}
  />
{:else if section.current.status === 'empty' && list.view.activeFilters > 0}
  <ListEmpty {list} icon="bell" title="No announcements yet" />
{:else if section.current.status === 'empty'}
  <EmptyState
    align="start"
    level={2}
    icon="bell"
    title="No announcements yet"
    description="Tell businesses about planned maintenance, a new feature or a change to plans."
  >
    {#snippet actions()}
      <Button onclick={() => edit(null)}>New announcement</Button>
    {/snippet}
  </EmptyState>
{:else if result.data}
  {@const data = result.data}
  <Table.Root
    label="Announcements, page {data.page} of {Math.max(1, data.totalPages)}"
    class={result.isFetching ? 'opacity-70 transition-opacity' : ''}
  >
    <Table.Header>
      <tr class="border-b">
        <Table.Head>Announcement</Table.Head>
        <Table.Head>Audience</Table.Head>
        <Table.Head>Status</Table.Head>
        <SortHead {list} key="publishAt" label="Showing" />
        <Table.Head numeric>Dismissed</Table.Head>
        <SortHead {list} key="createdAt" label="Created" />
        <Table.Head><span class="sr-only">Actions</span></Table.Head>
      </tr>
    </Table.Header>
    <Table.Body>
      {#each data.data as a (a.id)}
        {@const st = STATE[announcementState(a)]}
        <Table.Row>
          <Table.Cell class="h-16 py-2">
            <span class="flex items-start gap-3">
              <Icon
                name={TYPE_ICON[a.type as keyof typeof TYPE_ICON] ?? 'info'}
                size={20}
                class="mt-0.5 shrink-0 {TYPE_TONE[a.type] ?? 'text-muted-foreground'}"
              />
              <span class="flex min-w-0 flex-col gap-0.5">
                <span class="flex items-center gap-2 text-sm font-medium text-foreground">
                  <span class="truncate">{a.title}</span>
                  {#if a.isPinned}<Icon name="pin" size={16} class="text-muted-foreground" /><span
                      class="sr-only">Pinned</span
                    >{/if}
                </span>
                <span class="line-clamp-1 max-w-md text-xs text-muted-foreground">{a.content}</span>
              </span>
            </span>
          </Table.Cell>
          <Table.Cell class="text-sm">{ANNOUNCEMENT_TARGET_LABEL[a.target] ?? a.target}</Table.Cell>
          <Table.Cell><StatusBadge tone={st.tone} label={st.label} /></Table.Cell>
          <Table.Cell class="text-xs text-muted-foreground tabular-nums">{windowText(a)}</Table.Cell
          >
          <Table.Cell numeric class="text-sm tabular-nums">{count(a.dismissals ?? 0)}</Table.Cell>
          <Table.Cell class="text-sm text-muted-foreground tabular-nums"
            >{dateOrDash(a.createdAt)}</Table.Cell
          >
          <Table.Cell class="text-right">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <IconButton
                    {...props}
                    icon="more"
                    label="Actions for {a.title}"
                    variant="ghost"
                  />
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item onSelect={() => edit(a)}>
                  <Icon name="edit" size={16} /> Edit
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => toggle(a)}>
                  <Icon name={a.isActive ? 'eye-off' : 'eye'} size={16} />
                  {a.isActive ? 'Unpublish' : 'Publish'}
                </DropdownMenu.Item>
                <DropdownMenu.Separator />
                <DropdownMenu.Item
                  class="text-destructive"
                  onSelect={() => {
                    removing = a;
                    removeOpen = true;
                  }}
                >
                  <Icon name="trash" size={16} /> Delete
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </Table.Cell>
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
  <Pager page={data.page} totalPages={data.totalPages} onPage={(p) => list.setPage(p)} />
{/if}

<AnnouncementEditor bind:open={editorOpen} announcement={editing} onSaved={refresh} />

<ConfirmDialog
  bind:open={removeOpen}
  title="Delete “{removing?.title ?? ''}”?"
  description="It disappears for everyone, including people who haven’t seen it yet. To stop showing it but keep it, unpublish it instead."
  confirmLabel="Delete"
  tone="destructive"
  onConfirm={remove}
/>
