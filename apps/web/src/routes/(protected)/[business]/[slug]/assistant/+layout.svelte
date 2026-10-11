<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { fetchAgentSession, toPresentedError } from '@ocopus/client-core';
  import { publicEnv } from '$lib/env';
  import { tenantBase } from '$lib/tenant/paths';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { Button, toast } from '@ocopus/ui';
  import SessionsPanel from '$lib/assistant/SessionsPanel.svelte';
  import { codeForReason, stateForCode } from '$lib/assistant/states';
  import { conversationMarkdown, downloadText, exportFilename } from '$lib/assistant/export';
  import { assistantWorkspace } from '$lib/assistant/workspace.svelte';
  import type { LayoutProps } from './$types';

  /**
   * The assistant (assistant brief §4.2, §5.1–5.8). 1280: conversations
   * column (280 px) and the thread column; 375: the list is its own screen
   * and a thread is a push screen. Refused roles, features and plans render
   * their state here and never call the agent API (AI-FR-01). No floating
   * launcher anywhere (D17).
   */
  let { data, children }: LayoutProps = $props();

  const env = publicEnv();
  const access = $derived(data.assistant);
  const context = $derived(data.outcome === 'ok' ? data.context : null);
  const tenant = $derived(context ? tenantBase(context.business.type, context.business.slug) : '');
  // The workspace is the shell's (AssistantRoot), shared with the docked
  // panel, so a stream started in one continues in the other (AI-FR-05).
  // Present whenever access is allowed; a refused page never reads it.
  // svelte-ignore state_referenced_locally
  const workspace = access?.allowed ? assistantWorkspace() : null;
  const client = workspace?.client;

  const activeId = $derived(page.params.sessionId ?? null);

  // Shortcuts n, e, / outside editable elements (AI-FR-10); none destructive.
  function editable(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
  }
  async function exportCurrent() {
    if (!activeId || !workspace || !client) return;
    let pageData: Awaited<ReturnType<typeof fetchAgentSession>>;
    try {
      pageData = await fetchAgentSession(client, workspace.businessId, activeId);
    } catch (error) {
      toast.error("Couldn't export this conversation", {
        description: toPresentedError(error).message,
      });
      return;
    }
    const title = pageData.session.title ?? 'Conversation';
    downloadText(
      exportFilename(title),
      conversationMarkdown(title, pageData.messages, workspace.timezone),
    );
  }
  function onKeydown(event: KeyboardEvent) {
    if (
      !access?.allowed ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      editable(event.target)
    )
      return;
    if (document.querySelector('[role="dialog"]')) return;
    if (event.key === 'n') {
      event.preventDefault();
      void goto(`${tenant}/assistant/new`);
    } else if (event.key === '/') {
      const search = [
        ...document.querySelectorAll<HTMLInputElement>('input[aria-label="Search conversations"]'),
      ].find((el) => el.offsetParent !== null);
      if (search) {
        event.preventDefault();
        search.focus();
      }
    } else if (event.key === 'e' && activeId) {
      event.preventDefault();
      void exportCurrent();
    }
  }

  const refused = $derived(
    access && !access.allowed
      ? stateForCode(codeForReason(access.reason), {
          canManage: access.canManage,
          tenant,
          businessName: context?.business.name ?? '',
        })
      : null,
  );
</script>

<svelte:window onkeydown={onKeydown} />
<svelte:head><title>Assistant · {env.PUBLIC_APP_NAME}</title></svelte:head>

{#if refused}
  <div data-testid="assistant-refused" data-code={refused.code}>
    <StateNotice title={refused.title} body={refused.body} icon={refused.icon}>
      {#snippet actions()}
        {#if refused.action}<Button variant="outline" href={refused.action.href}
            >{refused.action.label}</Button
          >{/if}
      {/snippet}
    </StateNotice>
  </div>
{:else if access?.allowed}
  <div class="flex min-h-0 flex-1" data-testid="assistant-workspace">
    <SessionsPanel {activeId} class="hidden w-[17.5rem] shrink-0 border-r lg:flex" />
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      {@render children()}
    </div>
  </div>
{/if}
