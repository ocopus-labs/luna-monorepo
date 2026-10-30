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
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    ConfirmDialog,
    Dialog,
    ErrorState,
    Field,
    Icon,
    Input,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    RowActions,
    Switch,
    cn,
    toast,
    type RowAction,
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
      const title = page.session.title ?? m.ai_u4_conversation();
      downloadText(exportFilename(title), conversationMarkdown(title, page.messages, ws.timezone));
    } catch (error) {
      toast.error(toPresentedError(error).message);
    }
  }

  const titleOf = (s: AgentSession) => s.title ?? m.ai_u4_untitled();

  function rowActions(s: AgentSession): RowAction[] {
    return [
      { label: m.ai_u4_rename(), icon: 'edit', onSelect: () => startRename(s) },
      {
        label: s.pinned ? m.ai_u4_unpin() : m.ai_u4_pin(),
        icon: 'pin',
        onSelect: () => void patch(s, { pinned: !s.pinned }),
      },
      { label: m.ai_u4_export(), icon: 'download', onSelect: () => void exportSession(s.id) },
      {
        label: s.archived ? m.ai_u4_restore() : m.ai_u4_archive(),
        icon: s.archived ? 'unarchive' : 'archive',
        onSelect: () => void patch(s, { archived: !s.archived }),
      },
      {
        label: m.ai_u4_delete(),
        icon: 'trash',
        variant: 'destructive',
        separatorBefore: true,
        onSelect: () => {
          deleting = s;
          deleteError = null;
          deleteOpen = true;
        },
      },
    ];
  }
  function clearSearch() {
    input = '';
    term = '';
  }
</script>

<aside class={cn('flex min-h-0 flex-col', className)} aria-label={m.ai_u4_list_label()}>
  <div class="flex shrink-0 flex-col gap-4 px-4 pt-6 pb-3">
    <PageHeader title={m.ai_u4_title()}>
      {#snippet actions()}
        <Button variant="outline" href={`${ws.tenant}/assistant/new`} aria-keyshortcuts="n">
          <Icon name="plus" size={16} />{m.ai_u4_new()}
        </Button>
      {/snippet}
    </PageHeader>
    <Input
      bind:ref={searchRef}
      type="search"
      value={input}
      oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
      placeholder={m.ai_u4_search()}
      aria-label={m.ai_u4_search()}
      aria-keyshortcuts="/"
      data-assistant-search
    />
    <Field.Root orientation="horizontal" class="min-h-10 justify-between">
      <Field.Label class="text-sm font-normal text-muted-foreground">{m.ai_u4_archived()}</Field.Label>
      <Switch bind:checked={archived} />
    </Field.Root>
  </div>

  <div class="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
    {#if list.isError && !list.data}
      <div class="px-2">
        <ErrorState
          title={m.ai_u4_list_failed()}
          message={toPresentedError(list.error).message}
          onRetry={() => list.refetch()}
          retrying={list.isFetching}
        />
      </div>
    {:else if !list.data}
      <ListSkeleton rows={5} plain class="px-2" />
    {:else if sessions.length === 0}
      {#if term}
        <PageEmpty
          kind="filtered"
          level={2}
          class="mx-2"
          title={m.ai_u4_list_no_match({ term })}
          onClear={clearSearch}
        />
      {:else}
        <p class="px-3 py-6 text-sm text-pretty text-muted-foreground" data-testid="sessions-empty">
          {archived ? m.ai_u4_list_none_archived() : m.ai_u4_list_none()}
        </p>
      {/if}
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
              class="flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-lg px-3 py-2 focus-visible:outline-2 focus-visible:outline-ring"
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
            <RowActions label={titleOf(s)} actions={rowActions(s)} />
          </li>
        {/each}
      </ul>
      {#if moreCursor}
        <Button
          variant="ghost"
          class="mt-2 w-full"
          loading={loadingMore}
          onclick={loadMore}>{m.ai_u4_load_more()}</Button
        >
      {/if}
    {/if}
  </div>
</aside>

<Dialog.Root bind:open={renameOpen}>
  <Dialog.Content class="w-[min(28rem,calc(100%-2rem))]">
    <Dialog.Header>
      <Dialog.Title>{m.ai_u4_rename_title()}</Dialog.Title>
      <Dialog.Description>{m.ai_u4_rename_desc()}</Dialog.Description>
    </Dialog.Header>
    <Field.Root>
      <Field.Label>{m.ai_u4_name()}</Field.Label>
      <Input bind:value={renameValue} maxlength={120} />
    </Field.Root>
    <Dialog.Footer>
      <Button variant="ghost" onclick={() => (renameOpen = false)}>{m.ai_u4_cancel()}</Button>
      <Button
        variant="secondary"
        disabled={!renameValue.trim()}
        loading={renameBusy}
        onclick={saveRename}>{m.ai_u4_save()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  bind:open={deleteOpen}
  title={m.ai_u4_delete_title()}
  description={m.ai_u4_delete_body()}
  confirmLabel={m.ai_u4_delete()}
  tone="destructive"
  busy={deleteBusy}
  onConfirm={confirmDelete}
>
  {#if deleteError}<p class="text-sm text-destructive" role="alert">{deleteError}</p>{/if}
</ConfirmDialog>
