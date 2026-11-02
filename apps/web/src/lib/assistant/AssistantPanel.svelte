<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { threadView } from '@ocopus/client-core/svelte';
  import { IconButton, Sheet, cn } from '@ocopus/ui';
  import AssistantHome from './AssistantHome.svelte';
  import ThreadView from './ThreadView.svelte';
  import { assistantPanel, panelAllowedOn } from './panel.svelte';
  import { assistantWorkspace } from './workspace.svelte';

  /**
   * The assistant beside the live page (assistant brief §4.2, §5.6, D17;
   * PRD 15 AI-FR-05/06): docked at ≥ 1440 px as a third plane that pushes
   * the page, a non-modal region over the page at 1024–1439 px, and a
   * modal, focus-trapped sheet below that.
   *
   * Docking starts at 1440, not the brief's 1280: pages lay out on viewport
   * breakpoints, and pushing at 1280 leaves them about 490 px under a
   * desktop layout (the dashboard's figures overlapped). From 1440 the page
   * keeps room for its desktop layout. One store with the full page, so
   * "Open full page" mid-answer keeps the stream going.
   *
   * Never mounted on the till, the kitchen display, the hall board, the
   * public display or the assistant page itself, and there is no floating
   * bubble anywhere: it opens from the shell's assistant entry.
   */
  const ws = assistantWorkspace();

  // ≥ 1440 docked, 1024–1439 overlay, below that a sheet.
  let mode = $state<'docked' | 'overlay' | 'sheet'>('sheet');
  $effect(() => {
    const docked = window.matchMedia('(min-width: 90rem)');
    const overlay = window.matchMedia('(min-width: 64rem)');
    const update = () => {
      mode = docked.matches ? 'docked' : overlay.matches ? 'overlay' : 'sheet';
    };
    update();
    docked.addEventListener('change', update);
    overlay.addEventListener('change', update);
    return () => {
      docked.removeEventListener('change', update);
      overlay.removeEventListener('change', update);
    };
  });

  const allowedHere = $derived(panelAllowedOn(page.url.pathname));
  const open = $derived(assistantPanel.open && allowedHere);

  // Leaving for a page the panel never shows on closes it.
  $effect(() => {
    if (assistantPanel.open && !allowedHere) assistantPanel.reset();
  });

  const sessionId = $derived(assistantPanel.sessionId);
  const thread = $derived(sessionId ? ws.store.thread(sessionId) : null);
  const view = $derived(thread ? threadView(thread) : null);
  const title = $derived(view?.session?.title ?? (sessionId ? 'Conversation' : 'New conversation'));

  let region = $state<HTMLElement | null>(null);
  // Focus moves into the panel when it opens (the composer, once mounted).
  $effect(() => {
    if (!open || mode === 'sheet' || !region) return;
    queueMicrotask(() => {
      const target =
        region?.querySelector<HTMLTextAreaElement>('textarea:not([disabled])') ?? region;
      target?.focus();
    });
  });

  // Escape inside the non-modal panel closes it (AI-FR-06).
  $effect(() => {
    const el = region;
    if (!el) return;
    el.addEventListener('keydown', onKeydown);
    return () => el.removeEventListener('keydown', onKeydown);
  });

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      // An open menu or dialog inside handles its own Escape first.
      if (document.querySelector('[role="dialog"][data-state="open"], [role="menu"]')) return;
      event.preventDefault();
      assistantPanel.close();
    }
  }

  async function openFullPage() {
    const target = sessionId ? `${ws.tenant}/assistant/${sessionId}` : `${ws.tenant}/assistant`;
    assistantPanel.reset();
    await goto(target);
  }
</script>

{#snippet header()}
  <header class="flex h-12 shrink-0 items-center gap-1 border-b pr-1.5 pl-4">
    <div class="flex min-w-0 flex-1 items-baseline gap-2">
      <h2 class="shrink-0 text-sm font-semibold text-foreground" id="assistant-panel-title">
        {m.ai_u4_title()}
      </h2>
      <span class="truncate text-sm text-muted-foreground" data-testid="panel-session-title"
        >{title}</span
      >
    </div>
    <IconButton
      label={m.ai_u4_x_new_chat()}
      icon="edit"
      variant="ghost"
      disabled={!sessionId}
      onclick={() => assistantPanel.newChat()}
    />
    <IconButton
      label={m.ai_u4_x_full_page()}
      icon="fullscreen"
      variant="ghost"
      onclick={() => void openFullPage()}
    />
    <IconButton
      label={m.ai_u4_x_close()}
      icon="close"
      variant="ghost"
      onclick={() => assistantPanel.close()}
    />
  </header>
{/snippet}

{#snippet body()}
  <div class="flex min-h-0 flex-1 flex-col" data-testid="assistant-panel-body">
    {#key sessionId ?? 'new'}
      {#if sessionId}
        <ThreadView {sessionId} embedded />
      {:else}
        <AssistantHome
          embedded
          onStarted={(id) => assistantPanel.showSession(id)}
          handoff={() => assistantPanel.takeHandoff()}
        />
      {/if}
    {/key}
  </div>
{/snippet}

{#if mode === 'sheet'}
  <Sheet.Root
    bind:open={
      () => open,
      (next) => {
        if (!next) assistantPanel.close();
      }
    }
  >
    <Sheet.Content
      side="bottom"
      class="flex h-[calc(100dvh-0.5rem)] flex-col gap-0 p-0"
      showClose={false}
      aria-labelledby="assistant-panel-title"
      data-testid="assistant-panel"
      data-mode="sheet"
      onOpenAutoFocus={(event: Event) => {
        // Into the composer, not the header's first button (§5.6).
        event.preventDefault();
        const target = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(
          'textarea:not([disabled])',
        );
        queueMicrotask(() => target?.focus());
      }}
    >
      <Sheet.Title class="sr-only">{m.ai_u4_title()}</Sheet.Title>
      {@render header()}
      {@render body()}
    </Sheet.Content>
  </Sheet.Root>
{:else if open}
  <!-- Non-modal: the page beside it stays usable (§4.2). -->
  <section
    bind:this={region}
    tabindex="-1"
    aria-labelledby="assistant-panel-title"
    data-testid="assistant-panel"
    data-mode={mode}
    class={cn(
      'flex flex-col overflow-hidden bg-background outline-none motion-safe:animate-sheet-in-right',
      mode === 'docked'
        ? 'sticky top-3 h-[calc(100dvh-1.5rem)] w-[25rem] shrink-0 rounded-[1.25rem] shadow-xs'
        : 'fixed top-3 right-3 bottom-3 z-40 w-[25rem] rounded-[1.25rem] border shadow-lg',
    )}
  >
    {@render header()}
    {@render body()}
  </section>
{/if}
