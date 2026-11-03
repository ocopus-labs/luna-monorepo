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
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Select,
    actionsColumn,
    countColumn,
    createDataTable,
    textColumn,
    toast,
  } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import AnnouncementEditor from '$lib/admin/AnnouncementEditor.svelte';
  import { dateOrDash } from '$lib/admin/format';
  import AdminFilters from '$lib/admin/list/AdminFilters.svelte';
  import { listFreshness, listMeta, updatedWords } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa16 Announcements (platform-admin §11, PRD 18 ADM-FR-25; UI-4g List):
   * in-app notices to everyone, business owners, or managers and staff
   * (targeting reads each person's business roles, BE-PA-33). No email
   * broadcast (D18). Newest first; the server filters by type, audience,
   * state, created day (IST) and title. Every change is audited and
   * followed by a re-read of every admin list.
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
    placeholderData: (previous: Awaited<ReturnType<typeof fetchAnnouncements>> | undefined) =>
      previous,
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
  const updated = updatedWords(() => result.dataUpdatedAt);
  const metaLine = $derived(
    listMeta({
      total: result.data?.total,
      noun: ['announcement', 'announcements'],
      filtered: list.view.activeFilters > 0,
      updated: updated.words,
    }),
  );
  /** Nothing yet and no filters: the empty state carries "New announcement". */
  const firstRun = $derived(
    section.current.status === 'empty' && list.view.activeFilters === 0,
  );

  const ALL = '';
  const typeOptions = [{ value: ALL, label: 'Any type' }, ...ANNOUNCEMENT_TYPE_OPTIONS];
  const audienceOptions = [
    { value: ALL, label: 'Any audience' },
    ...Object.entries(ANNOUNCEMENT_TARGET_LABEL)
      .filter(([value]) => value !== 'specific_plan')
      .map(([value, label]) => ({ value, label })),
  ];
  const stateOptions = [
    { value: ALL, label: 'Any state' },
    { value: 'live', label: 'Live' },
    { value: 'scheduled', label: 'Scheduled' },
    { value: 'expired', label: 'Ended' },
    { value: 'off', label: 'Unpublished' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;

  const STATE_WORD = {
    draft: 'Unpublished',
    scheduled: 'Scheduled',
    live: 'Live',
    ended: 'Ended',
  } as const;
  const typeWord = (t: string) => ANNOUNCEMENT_TYPE_OPTIONS.find((o) => o.value === t)?.label ?? t;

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

  /** When it shows: "From 3 Nov, 8:30 pm · no end". */
  const windowText = (a: Announcement) => {
    const s = a.publishAt ? `From ${formatDateTime(a.publishAt)}` : 'From publishing';
    const e = a.expiresAt ? `until ${formatDateTime(a.expiresAt)}` : 'no end';
    return `${s} · ${e}`;
  };

  const rows = $derived(result.data?.data ?? []);
  const model = createDataTable<Announcement>({
    get data() {
      return rows;
    },
    get rowCount() {
      return result.data?.total ?? 0;
    },
    getRowId: (a) => a.id,
    mode: 'server',
    // The API's page size (`limit`), never a guess: it differs per list.
    features: { sorting: true, pagination: { pageSizes: [20] } },
    ...list.table(() => result.data?.limit ?? 20),
    columns: [
      textColumn<Announcement>({
        id: 'title',
        header: 'Announcement',
        value: (a) => a.title,
        sub: (a) =>
          `${typeWord(a.type)} · ${ANNOUNCEMENT_TARGET_LABEL[a.target] ?? a.target}`,
        tag: (a) => (a.isPinned ? 'Pinned' : null),
        primary: true,
        def: { enableSorting: false, size: 300 },
      }),
      textColumn<Announcement>({
        id: 'publishAt',
        header: 'Showing',
        value: (a) => STATE_WORD[announcementState(a)],
        sub: windowText,
        def: { enableSorting: list.sortable('publishAt'), sortDescFirst: true, size: 260 },
      }),
      countColumn<Announcement>({
        id: 'dismissals',
        header: 'Dismissed',
        count: (a) => a.dismissals ?? 0,
        def: { enableSorting: false, size: 110 },
      }),
      textColumn<Announcement>({
        id: 'createdAt',
        header: 'Created',
        value: (a) => dateOrDash(a.createdAt),
        def: { enableSorting: list.sortable('createdAt'), sortDescFirst: true, size: 130 },
      }),
      actionsColumn<Announcement>({
        label: (a) => a.title,
        actions: (a) => [
          { label: 'Edit', icon: 'edit', onSelect: () => edit(a) },
          {
            label: a.isActive ? 'Unpublish' : 'Publish',
            icon: a.isActive ? 'eye-off' : 'eye',
            onSelect: () => void toggle(a),
          },
          {
            label: 'Delete',
            icon: 'trash',
            variant: 'destructive',
            separatorBefore: true,
            onSelect: () => {
              removing = a;
              removeOpen = true;
            },
          },
        ],
      }),
    ],
  });
</script>

<svelte:head><title>Announcements · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title="Announcements"
    description="In-app notices for everyone, business owners, or managers and staff. People can dismiss them; nothing is emailed."
  >
    {#snippet meta()}{#if !firstRun}{metaLine}{/if}{/snippet}
    {#snippet actions()}
      {#if !firstRun}
        <Button onclick={() => edit(null)}><Icon name="plus" size={16} /> New announcement</Button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if firstRun}
    <PageEmpty
      kind="first-run"
      icon="bell"
      title="No announcements yet"
      description="Tell businesses about planned maintenance, a new feature or a change to plans. It shows in their app until they dismiss it."
      action={{ label: 'New announcement', icon: 'plus', onclick: () => edit(null) }}
    />
  {:else}
    <div class="flex flex-col gap-4">
      <AdminFilters
        {list}
        label="Search announcements by title"
        searchPlaceholder="Title"
        dateLabel="Created"
        fetching={result.isFetching}
        onRefresh={reread}
      >
        {#snippet filters()}
          <Select
            class="w-36"
            aria-label="State"
            options={stateOptions}
            value={facet('state')}
            onValueChange={(v) => list.set({ state: v || null })}
          />
          <Select
            class="w-40"
            aria-label="Type"
            options={typeOptions}
            value={facet('type')}
            onValueChange={(v) => list.set({ type: v || null })}
          />
          <Select
            class="w-48"
            aria-label="Audience"
            options={audienceOptions}
            value={facet('target')}
            onValueChange={(v) => list.set({ target: v || null })}
          />
        {/snippet}
      </AdminFilters>

      <DataTable
        {model}
        label="Announcements"
        status={tableStatus(section.current.status)}
        errorMessage="Couldn’t load the announcements. Live ones keep showing in the app."
        onRetry={() => result.refetch()}
        retrying={result.isFetching}
        rowLabel={(a) => a.title}
        stickyFirstColumn
        skeletonRows={5}
        class={result.isFetching && !result.isPending ? 'opacity-70 transition-opacity' : ''}
      >
        {#snippet empty()}
          <PageEmpty
            kind="filtered"
            title="No announcements match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {/snippet}
      </DataTable>
    </div>
  {/if}
</div>

<AnnouncementEditor bind:open={editorOpen} announcement={editing} onSaved={refresh} />

<ConfirmDialog
  bind:open={removeOpen}
  title="Delete “{removing?.title ?? ''}”?"
  description="It disappears for everyone, including people who haven’t seen it yet. To stop showing it but keep it, unpublish it instead."
  confirmLabel="Delete"
  tone="destructive"
  onConfirm={remove}
/>
