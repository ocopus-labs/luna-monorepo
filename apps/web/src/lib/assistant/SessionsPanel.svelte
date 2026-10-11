<script lang="ts">
  import { goto } from '$app/navigation';
  import {
    agentKeys,
    deleteAgentSession,
    fetchAgentSession,
    formatRelative,
    listAgentSessions,
    toPresentedError,
    updateAgentSession,
    type AgentSession,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    ConfirmDialog,
    Dialog,
    DropdownMenu,
    ErrorState,
    Field,
    Icon,
    IconButton,
    Input,
    Skeleton,
    Switch,
    cn,
    toast,
  } from '@ocopus/ui';
  import { conversationMarkdown, downloadText, exportFilename } from './export';
  import { assistantWorkspace } from './workspace.svelte';

  /**
   * The conversations list (assistant brief §5.7, PRD 15 AI-FR-08): search,
   * an Archived switch, rows (not cards) and one menu per row. Reads are
   * uncached; every change refreshes the list from the server.
   */
  interface Props {
    activeId?: string | null;
    searchRef?: HTMLInputElement | null;
    class?: string;
  }

  let { activeId = null, searchRef = $bindable(null), class: className }: Props = $props();

  const ws = assistantWorkspace();
  const queryClient = useQueryClient();

  let input = $state('');
  let term = $state('');
  let archived = $state(false);
  let debounce: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    input = value;
    clearTimeout(debounce);
    debounce = setTimeout(() => (term = value.trim()), 250);
  }

  const list = createQuery(() => ({
    queryKey: agentKeys.sessions(ws.businessId, term, archived),
    queryFn: () => listAgentSessions(ws.client, ws.businessId, { q: term, archived }),
    staleTime: 0,
  }));

  let more = $state<AgentSession[]>([]);
  let moreCursor = $state<string | null>(null);
  let loadingMore = $state(false);
  $effect(() => {
    void list.data;
    more = [];
    moreCursor = list.data?.nextCursor ?? null;
  });
  async function loadMore() {
    if (!moreCursor || loadingMore) return;
    loadingMore = true;
    try {
      const page = await listAgentSessions(ws.client, ws.businessId, {
        q: term,
        archived,
        cursor: moreCursor,
      });
      const known = new Set([...(list.data?.sessions ?? []), ...more].map((s) => s.id));
      more = [...more, ...page.sessions.filter((s) => !known.has(s.id))];
      moreCursor = page.nextCursor;
    } catch (error) {
      toast.error(toPresentedError(error).message);
    } finally {
      loadingMore = false;
    }
  }
  const sessions = $derived([...(list.data?.sessions ?? []), ...more]);
  const refresh = () => queryClient.invalidateQueries({ queryKey: agentKeys.all(ws.businessId) });

  async function patch(
    s: AgentSession,
    change: { pinned?: boolean; archived?: boolean; title?: string },
  ) {
    try {
      await updateAgentSession(ws.client, ws.businessId, s.id, change);
      await refresh();
      ws.store.thread(s.id).session = null;
      void ws.store.thread(s.id).hydrate({ quiet: true });
    } catch (error) {
      toast.error(toPresentedError(error).message);
    }
  }

  // ── rename ──
  let renaming = $state<AgentSession | null>(null);
  let renameOpen = $state(false);
  let renameValue = $state('');
  let renameBusy = $state(false);
  function startRename(s: AgentSession) {
    renaming = s;
    renameValue = s.title ?? '';
    renameOpen = true;
  }
  async function saveRename() {
    if (!renaming || !renameValue.trim()) return;
    renameBusy = true;
    await patch(renaming, { title: renameValue.trim() });
    renameBusy = false;
    renameOpen = false;
  }

  // ── delete ──
  let deleting = $state<AgentSession | null>(null);
  let deleteOpen = $state(false);
  let deleteBusy = $state(false);
  let deleteError = $state<string | null>(null);
  async function confirmDelete() {
    if (!deleting) return;
    deleteBusy = true;
    deleteError = null;
    try {
      await deleteAgentSession(ws.client, ws.businessId, deleting.id);
      ws.store.forget(deleting.id);
      deleteOpen = false;
      await refresh();
      if (deleting.id === activeId) await goto(`${ws.tenant}/assistant`);
    } catch (error) {
      deleteError = toPresentedError(error).message;
    } finally {
      deleteBusy = false;
    }
  }

  export async function exportSession(id: string) {
    try {
      const page = await fetchAgentSession(ws.client, ws.businessId, id);
      const title = page.session.title ?? 'Conversation';
      downloadText(exportFilename(title), conversationMarkdown(title, page.messages, ws.timezone));
    } catch (error) {
      toast.error(toPresentedError(error).message);
    }
  }

  const titleOf = (s: AgentSession) => s.title ?? 'New conversation';
</script>

<aside class={cn('flex min-h-0 flex-col', className)} aria-label="Conversations">
  <div class="flex shrink-0 flex-col gap-3 px-3 pt-4 pb-3">
    <div class="flex items-center justify-between gap-2 px-1">
      <h2 class="text-base font-semibold text-foreground">Assistant</h2>
      <Button size="sm" variant="outline" href={`${ws.tenant}/assistant/new`} aria-keyshortcuts="n">
        <Icon name="plus" size={16} />New
      </Button>
    </div>
    <Input
      bind:ref={searchRef}
      type="search"
      value={input}
      oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
      placeholder="Search conversations"
      aria-label="Search conversations"
      aria-keyshortcuts="/"
    />
    <Field.Root orientation="horizontal" class="justify-between px-1">
      <Field.Label class="text-sm font-normal text-muted-foreground">Archived</Field.Label>
      <Switch bind:checked={archived} />
    </Field.Root>
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
    {#if list.isError}
      <div class="px-2">
        <ErrorState
          title="Couldn't load conversations"
          message={toPresentedError(list.error).message}
          onRetry={() => list.refetch()}
          retrying={list.isFetching}
        />
      </div>
    {:else if !list.data}
      <ul class="flex flex-col" aria-busy="true">
        <li class="sr-only">Loading conversations…</li>
        {#each [0, 1, 2, 3, 4] as i (i)}
          <li class="flex flex-col gap-1.5 px-3 py-3" aria-hidden="true">
            <Skeleton class="h-4 w-4/5" /><Skeleton class="h-3 w-16" />
          </li>
        {/each}
      </ul>
    {:else if sessions.length === 0}
      <p class="px-3 py-6 text-sm text-muted-foreground" data-testid="sessions-empty">
        {term
          ? `No conversations match ‘${term}’`
          : archived
            ? 'Nothing archived'
            : 'No conversations yet'}
      </p>
    {:else}
      <ul class="flex flex-col gap-0.5" data-testid="sessions-list">
        {#each sessions as s (s.id)}
          <li
            class={cn(
              'group flex items-center gap-1 rounded-lg pr-1',
              s.id === activeId ? 'bg-muted' : 'hover:bg-muted/60',
            )}
          >
            <a
              href={`${ws.tenant}/assistant/${s.id}`}
              aria-current={s.id === activeId ? 'page' : undefined}
              class="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-lg px-3 py-2 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span class="flex items-center gap-1.5">
                {#if s.pinned}<Icon
                    name="pin"
                    size={16}
                    class="shrink-0 text-muted-foreground"
                  />{/if}
                <span class="truncate text-sm text-foreground">{titleOf(s)}</span>
              </span>
              <span class="text-xs text-muted-foreground">{formatRelative(s.lastMessageAt)}</span>
            </a>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <IconButton
                    {...props}
                    icon="more"
                    size="sm"
                    label={`Actions for ${titleOf(s)}`}
                    class="text-muted-foreground"
                  />
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item onSelect={() => startRename(s)}
                  ><Icon name="edit" size={16} />Rename</DropdownMenu.Item
                >
                <DropdownMenu.Item onSelect={() => void patch(s, { pinned: !s.pinned })}
                  ><Icon name="pin" size={16} />{s.pinned ? 'Unpin' : 'Pin'}</DropdownMenu.Item
                >
                <DropdownMenu.Item onSelect={() => void exportSession(s.id)}
                  ><Icon name="download" size={16} />Export as Markdown</DropdownMenu.Item
                >
                <DropdownMenu.Item onSelect={() => void patch(s, { archived: !s.archived })}
                  ><Icon name={s.archived ? 'unarchive' : 'archive'} size={16} />{s.archived
                    ? 'Restore'
                    : 'Archive'}</DropdownMenu.Item
                >
                <DropdownMenu.Separator />
                <DropdownMenu.Item
                  class="text-destructive"
                  onSelect={() => {
                    deleting = s;
                    deleteError = null;
                    deleteOpen = true;
                  }}><Icon name="trash" size={16} />Delete</DropdownMenu.Item
                >
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </li>
        {/each}
      </ul>
      {#if moreCursor}
        <Button
          variant="ghost"
          size="sm"
          class="mt-2 w-full"
          loading={loadingMore}
          onclick={loadMore}>Load more</Button
        >
      {/if}
    {/if}
  </div>
</aside>

<Dialog.Root bind:open={renameOpen}>
  <Dialog.Content class="w-[min(28rem,calc(100%-2rem))]">
    <Dialog.Header>
      <Dialog.Title>Rename conversation</Dialog.Title>
      <Dialog.Description>Only you see your conversations.</Dialog.Description>
    </Dialog.Header>
    <Field.Root>
      <Field.Label>Name</Field.Label>
      <Input bind:value={renameValue} maxlength={120} />
    </Field.Root>
    <Dialog.Footer>
      <Button variant="ghost" onclick={() => (renameOpen = false)}>Cancel</Button>
      <Button
        variant="secondary"
        disabled={!renameValue.trim()}
        loading={renameBusy}
        onclick={saveRename}>Save</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={deleteOpen}
  title="Delete this conversation?"
  description="The record of actions it took stays in the audit log."
  confirmLabel="Delete"
  tone="destructive"
  busy={deleteBusy}
  onConfirm={confirmDelete}
>
  {#if deleteError}<p class="text-sm text-destructive" role="alert">{deleteError}</p>{/if}
</ConfirmDialog>
