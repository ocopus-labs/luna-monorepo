<script lang="ts">
  import { goto } from '$app/navigation';
  import { agentErrorOf, createAgentSession, type AgentError } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, Skeleton } from '@ocopus/ui';
  import BlockedState from './BlockedState.svelte';
  import ComposerArea from './ComposerArea.svelte';
  import ConsentBlock from './ConsentBlock.svelte';
  import { suggestionsFor } from './suggestions';
  import { assistantWorkspace } from './workspace.svelte';

  /**
   * A new conversation (assistant brief §5.1): the assistant icon, one line,
   * four suggestions for this role, and the composer. The session is created
   * on the first send; if that fails the text stays in the composer
   * (AI-FR-09).
   */
  interface Props {
    /** Inside the docked panel: tighter, two suggestions, no navigation (§5.6). */
    embedded?: boolean;
    /** Embedded: the conversation a send just started, for the panel to show. */
    onStarted?: (sessionId: string) => void;
    /**
     * A question handed off from the dashboard or reports (AI-FR-42), taken
     * once: sent when nothing blocks it, otherwise left in the composer.
     */
    handoff?: () => string | null;
  }

  let { embedded = false, onStarted, handoff }: Props = $props();

  const ws = assistantWorkspace();
  const status = $derived(ws.status);
  const checking = $derived(status === null && !ws.statusError);
  const statusCode = $derived(ws.statusError ? agentErrorOf(ws.statusError).code : null);
  const pageBlock = $derived(
    statusCode ?? (status && !status.ready && status.code !== 'NO_PROVIDER' ? status.code : null),
  );
  const consentNeeded = $derived(status?.ready === true && status.consent.required);
  const chips = $derived(suggestionsFor(ws.role, ws.enabledFeatures, embedded ? 2 : 4));

  let draft = $state(ws.store.drafts.get('new') ?? '');
  $effect(() => {
    ws.store.drafts.set('new', draft);
  });
  let composerRef = $state<HTMLTextAreaElement | null>(null);
  let error = $state<AgentError | null>(null);
  let creating = $state(false);

  async function start(text: string) {
    const question = text.trim();
    if (!question || creating) return;
    creating = true;
    error = null;
    try {
      const session = await createAgentSession(ws.client, ws.businessId);
      draft = '';
      ws.store.drafts.delete('new');
      const thread = ws.store.thread(session.id);
      void thread.send(question);
      void ws.refreshSessions();
      if (onStarted) onStarted(session.id);
      else await goto(`${ws.tenant}/assistant/${session.id}`);
    } catch (cause) {
      error = agentErrorOf(cause);
    } finally {
      creating = false;
    }
  }
  let retrying = $state(false);

  // ── hand-off (AI-FR-42): one session create and one send, or the composer ──
  let handoffDone = false;
  $effect(() => {
    if (handoffDone || !handoff) return;
    // Wait for status: whether it can be sent depends on it.
    if (status === null && !ws.statusError) return;
    handoffDone = true;
    const text = handoff();
    if (!text) return;
    const quota = status?.ready ? status.quota : null;
    const blocked =
      !status?.ready ||
      status.consent.required ||
      !ws.online ||
      quota?.business.state === 'exhausted' ||
      (quota?.person ? quota.person.used >= quota.person.limit : false);
    if (blocked) {
      // Consent, the allowance, the provider or the network: the question
      // waits in the composer for the user to send when they can.
      draft = text;
      return;
    }
    void start(text);
  });
</script>

<div class="flex min-h-0 flex-1 flex-col" data-testid="assistant-home">
  <div class="min-h-0 flex-1 overflow-y-auto">
    <div
      class={embedded
        ? 'flex min-h-full w-full flex-col justify-end gap-5 px-4 py-6'
        : 'mx-auto flex min-h-full w-full max-w-[47.5rem] flex-col justify-center gap-6 px-4 py-10 sm:px-6'}
    >
      {#if pageBlock}
        <BlockedState
          code={pageBlock}
          {retrying}
          onRetry={async () => {
            retrying = true;
            await ws.refreshStatus();
            retrying = false;
          }}
        />
      {:else}
        <div class="flex flex-col gap-4">
          <span
            class="flex size-12 items-center justify-center rounded-xl bg-muted text-foreground"
          >
            <Icon name="assistant" variant="duotone" size={24} />
          </span>
          <svelte:element
            this={embedded ? 'p' : 'h2'}
            class={embedded
              ? 'max-w-sm text-base font-semibold tracking-tight text-balance text-foreground'
              : 'max-w-md text-xl font-semibold tracking-tight text-balance text-foreground'}
          >
            {m.ai_u4_ask_heading()}
          </svelte:element>
        </div>
        {#if checking}
          <div class="flex flex-wrap gap-2" aria-hidden="true">
            {#each [176, 208, 160] as w (w)}<Skeleton
                class="h-9 rounded-lg"
                style="width: {w}px"
              />{/each}
          </div>
        {:else if status?.ready}
          <ul class="flex flex-wrap gap-2" aria-label={m.ai_u4_suggested()}>
            {#each chips as chip (chip)}
              <li>
                <Button
                  variant="outline"
                  size="sm"
                  class="h-auto min-h-10 py-2 text-left whitespace-normal"
                  disabled={consentNeeded || creating || !ws.online}
                  onclick={() => void start(chip)}>{chip}</Button
                >
              </li>
            {/each}
          </ul>
          <ConsentBlock onDone={() => composerRef?.focus()} />
        {/if}
      {/if}
    </div>
  </div>
  {#if !pageBlock}
    <div
      class={embedded
        ? 'shrink-0 border-t bg-background px-3 pt-3 pb-3'
        : 'shrink-0 border-t bg-background px-4 pt-3 pb-3 sm:px-6'}
    >
      <div class={embedded ? 'w-full' : 'mx-auto w-full max-w-[47.5rem]'}>
        {#if checking}
          <div class="flex flex-col gap-2" aria-busy="true">
            <span class="sr-only">{m.ai_u4_checking()}</span>
            <Skeleton class="h-[3.75rem] w-full rounded-xl" />
            <Skeleton class="h-4 w-80 max-w-full" />
          </div>
        {:else}
          <ComposerArea
            bind:value={draft}
            bind:ref={composerRef}
            streaming={creating}
            {error}
            onSend={() => void start(draft)}
          />
        {/if}
      </div>
    </div>
  {/if}
</div>
