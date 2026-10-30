<script lang="ts">
  import { goto } from '$app/navigation';
  import { branchAgentSession, rateAgentMessage, toPresentedError } from '@ocopus/client-core';
  import { threadView } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, ErrorState, Icon, Skeleton, toast } from '@ocopus/ui';
  import ComposerArea from './ComposerArea.svelte';
  import ConsentBlock from './ConsentBlock.svelte';
  import MessageView from './MessageView.svelte';
  import BlockedState from './BlockedState.svelte';
  import { stateForCode } from './states';
  import { stoppedCountsNote } from './allowance';
  import { assistantWorkspace } from './workspace.svelte';

  /**
   * One conversation (assistant brief §5.2, PRD 15 AI-FR-11..23): the server's
   * history, newest at the bottom, the composer pinned under it. The thread
   * comes from the business store, so a stream started here keeps going if
   * the user moves away and comes back.
   */
  interface Props {
    sessionId: string;
    /** Inside the docked panel: the panel owns the header (§5.6). */
    embedded?: boolean;
  }

  let { sessionId, embedded = false }: Props = $props();

  const ws = assistantWorkspace();
  // The component is keyed by session, so the thread is fixed for its life.
  // svelte-ignore state_referenced_locally
  const thread = ws.store.thread(sessionId);
  const view = threadView(thread);

  $effect(() => {
    if (view.status === 'idle') void thread.hydrate();
  });

  // ── draft (kept across navigation, memory only) ──
  // Seeded from the store's draft for this session; the parent keys this
  // component by session, so it is read once per conversation.
  let draft = $derived(ws.store.drafts.get(sessionId) ?? '');
  let composerRef = $state<HTMLTextAreaElement | null>(null);
  $effect(() => {
    ws.store.drafts.set(sessionId, draft);
  });
  // A refused send gives its text back to the composer (AI-FR-09).
  $effect(() => {
    if (view.sendError) {
      const text = thread.takeRejectedText();
      if (text && !draft.trim()) draft = text;
    }
  });

  async function send() {
    const text = draft;
    draft = '';
    stick = true;
    await thread.send(text);
  }

  // ── scrolling: follow only when the user is at the bottom ──
  let scroller = $state<HTMLDivElement | null>(null);
  let stick = $state(true);
  function onScroll() {
    if (!scroller) return;
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
  }
  function toBottom() {
    scroller?.scrollTo({ top: scroller.scrollHeight });
    stick = true;
  }
  $effect(() => {
    void view.messages;
    if (stick && scroller) queueMicrotask(() => scroller?.scrollTo({ top: scroller.scrollHeight }));
  });

  // ── "Answer ready", once per turn ──
  let announcement = $state('');
  let wasStreaming = false;
  $effect(() => {
    const streaming = view.streaming;
    if (wasStreaming && !streaming) announcement = 'Answer ready';
    if (streaming) announcement = '';
    wasStreaming = streaming;
  });

  async function rate(messageId: string, rating: 'up' | 'down') {
    try {
      await rateAgentMessage(ws.client, ws.businessId, messageId, rating);
      await thread.hydrate({ quiet: true });
    } catch (error) {
      toast.error(toPresentedError(error).message);
    }
  }

  async function branch(messageId: string) {
    try {
      const copy = await branchAgentSession(ws.client, ws.businessId, sessionId, messageId);
      await ws.refreshSessions();
      await goto(`${ws.tenant}/assistant/${copy.id}`);
    } catch (error) {
      toast.error(toPresentedError(error).message);
    }
  }

  const lastId = $derived(view.messages[view.messages.length - 1]?.id);
  const loadError = $derived(view.loadError);
  const notFound = $derived(loadError?.code === 'SESSION_NOT_FOUND');
  const loading = $derived(view.status === 'loading' || (view.status === 'idle' && !view.session));
  const interrupted = $derived(
    !!view.streamError && ['PROVIDER_ERROR', 'INTERRUPTED'].includes(view.streamError.code),
  );
  const title = $derived(
    view.session?.title ?? (view.loadError ? 'Conversation' : loading ? '' : 'New conversation'),
  );
  const timezone = $derived(ws.timezone);
  const stoppedCounts = $derived(
    stoppedCountsNote(ws.status?.ready === true ? ws.status.quota : null),
  );
  const currency = $derived(ws.currency);
  // TURN_TOO_LARGE (BE-AI-07) is explained by the turn itself: its persisted
  // part renders "Stopped here…" in the message, so no generic error here.
  const otherStreamError = $derived(
    view.streamError && !interrupted && view.streamError.code !== 'TURN_TOO_LARGE'
      ? stateForCode(view.streamError.code, ws)
      : null,
  );
</script>

<div class="flex min-h-0 flex-1 flex-col" data-testid="assistant-thread">
  {#if !embedded}<header class="flex h-14 shrink-0 items-center gap-2 border-b px-3 sm:px-5">
      <Button
        variant="ghost"
        size="icon"
        class="lg:hidden"
        href={`${ws.tenant}/assistant`}
        aria-label={m.ai_u4_missing_action()}
      >
        <Icon name="arrow-left" size={20} />
      </Button>
      <h2 class="min-w-0 flex-1 truncate text-base font-semibold text-foreground">{title}</h2>
    </header>{/if}

  {#if notFound}
    <div class="px-4 py-6 sm:px-8">
      <BlockedState code="SESSION_NOT_FOUND" />
    </div>
  {:else if loadError && view.messages.length === 0}
    <div class="px-4 py-6 sm:px-8">
      <ErrorState
        title={m.ai_u4_thread_failed()}
        message={stateForCode(loadError.code, ws).body}
        onRetry={() => void thread.hydrate()}
        retrying={view.status === 'loading'}
      />
    </div>
  {:else}
    <div
      bind:this={scroller}
      onscroll={onScroll}
      class="relative min-h-0 flex-1 overflow-y-auto"
      data-testid="thread-scroller"
    >
      <div
        class={embedded
          ? 'flex w-full flex-col gap-6 px-4 pt-5 pb-6'
          : 'mx-auto flex w-full max-w-[47.5rem] flex-col gap-6 px-4 pt-6 pb-8 sm:px-6'}
      >
        {#if view.prevCursor}
          <Button
            variant="ghost"
            size="sm"
            class="self-center text-muted-foreground"
            disabled={view.streaming || view.loadingEarlier}
            loading={view.loadingEarlier}
            onclick={() => void thread.loadEarlier()}>Load earlier</Button
          >
        {/if}
        {#if loading && view.messages.length === 0}
          <div class="flex flex-col gap-8" aria-busy="true">
            <span class="sr-only">Loading the conversation…</span>
            {#each [0, 1] as i (i)}
              <div class="flex flex-col gap-3" aria-hidden="true">
                <Skeleton class="h-10 w-56 self-end rounded-xl" />
                <Skeleton class="h-4 w-full max-w-lg" />
                <Skeleton class="h-4 w-4/5 max-w-md" />
              </div>
            {/each}
          </div>
        {/if}
        {#each view.messages as message (message.id)}
          <MessageView
            {message}
            {view}
            last={message.id === lastId}
            {timezone}
            {currency}
            interrupted={interrupted && message.id === lastId && message.role === 'assistant'}
            focusApproval={message.id === lastId}
            {stoppedCounts}
            onRegenerate={message.role === 'assistant'
              ? () => void thread.regenerate(message.id)
              : undefined}
            onEdit={message.role === 'user'
              ? (text) => void thread.editAndResend(message.id, text)
              : undefined}
            onBranch={() => void branch(message.id)}
            onRate={(r) => void rate(message.id, r)}
          />
        {/each}
        {#if interrupted && view.messages[view.messages.length - 1]?.role !== 'assistant'}
          <p class="text-sm text-muted-foreground" data-testid="interrupted">
            Interrupted. The AI service stopped answering.
          </p>
        {/if}
        {#if interrupted}
          <Button
            variant="outline"
            size="sm"
            class="self-start"
            onclick={() => {
              const last = view.messages[view.messages.length - 1];
              if (last) void thread.regenerate(last.id);
            }}>Regenerate</Button
          >
        {/if}
        <ConsentBlock onDone={() => composerRef?.focus()} />
        {#if otherStreamError}
          <p class="text-sm text-destructive" role="alert">
            {otherStreamError.title}. {otherStreamError.body}
            <span class="text-xs text-muted-foreground">({otherStreamError.code})</span>
          </p>
        {/if}
      </div>
    </div>
    {#if !stick}
      <div class="relative">
        <Button
          variant="outline"
          size="sm"
          class="absolute -top-14 left-1/2 -translate-x-1/2 rounded-full shadow-sm"
          onclick={toBottom}>Jump to latest</Button
        >
      </div>
    {/if}
    <div
      class={embedded
        ? 'shrink-0 border-t bg-background px-3 pt-3 pb-3'
        : 'shrink-0 border-t bg-background px-4 pt-3 pb-3 sm:px-6'}
    >
      <div class={embedded ? 'w-full' : 'mx-auto w-full max-w-[47.5rem]'}>
        <ComposerArea
          bind:value={draft}
          bind:ref={composerRef}
          streaming={view.streaming}
          waiting={view.unanswered}
          error={view.sendError}
          onSend={send}
          onStop={() => thread.stop()}
        />
      </div>
    </div>
  {/if}
  <div class="sr-only" aria-live="polite">{announcement}</div>
</div>
