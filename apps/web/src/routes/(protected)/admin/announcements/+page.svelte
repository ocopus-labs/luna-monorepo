<script lang="ts">
  import {
    ANNOUNCEMENT_TARGET_LABEL,
    adminRevenueKeys,
    announcementState,
    deleteAnnouncement,
    fetchAnnouncements,
    formatDateTime,
    toPresentedError,
    toggleAnnouncement,
    type Announcement,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    DropdownMenu,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    StatusBadge,
    Table,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import AnnouncementEditor from '$lib/admin/AnnouncementEditor.svelte';
  import Pager from '$lib/admin/Pager.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { pageParam, setUrlParams } from '$lib/admin/url';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa16 Announcements (platform-admin §11, PRD 18 ADM-FR-25): in-app
   * notices to everyone, business owners, or managers and staff (targeting
   * reads each person's business roles, BE-PA-33). No email broadcast
   * (D18). Every change is audited and followed by an uncached re-read.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const current = $derived(pageParam(page.url));

  const list = createQuery(() => ({
    queryKey: adminRevenueKeys.announcements(current),
    queryFn: () => fetchAnnouncements(client, current),
    staleTime: 0,
  }));
  const section = sectionState(
    () => list,
    () => ({ isEmpty: (d) => d.data.length === 0 }),
  );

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
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['admin', 'announcements'] });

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

{#if section.current.status === 'loading'}
  <TableSkeleton
    label="Loading announcements"
    headers={['Announcement', 'Audience', 'Status', 'Showing', 'Dismissed', '']}
    rows={5}
  />
{:else if section.current.status === 'error'}
  <ErrorState
    level={2}
    title="Couldn’t load the announcements"
    message={section.current.error.message}
    onRetry={() => list.refetch()}
    retrying={list.isFetching}
  />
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
{:else if list.data}
  {@const result = list.data}
  <Table.Root
    label="Announcements, newest first"
    class={list.isFetching ? 'opacity-70 transition-opacity' : ''}
  >
    <Table.Header>
      <tr class="border-b">
        <Table.Head>Announcement</Table.Head>
        <Table.Head>Audience</Table.Head>
        <Table.Head>Status</Table.Head>
        <Table.Head>Showing</Table.Head>
        <Table.Head numeric>Dismissed</Table.Head>
        <Table.Head><span class="sr-only">Actions</span></Table.Head>
      </tr>
    </Table.Header>
    <Table.Body>
      {#each result.data as a (a.id)}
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
  <Pager
    page={result.page}
    totalPages={result.totalPages}
    total={result.total}
    noun={['announcement', 'announcements']}
    onPage={(p) => setUrlParams(page.url, { page: String(p) }, true)}
  />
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
