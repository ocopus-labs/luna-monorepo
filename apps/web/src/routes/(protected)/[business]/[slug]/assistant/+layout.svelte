<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    agentKeys,
    fetchAgentStatus,
    fetchAgentSession,
    toPresentedError,
    type AgentStatus,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { publicEnv } from '$lib/env';
  import { tenantBase } from '$lib/tenant/paths';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { Button, toast } from '@ocopus/ui';
  import SessionsPanel from '$lib/assistant/SessionsPanel.svelte';
  import { codeForReason, stateForCode } from '$lib/assistant/states';
  import { conversationMarkdown, downloadText, exportFilename } from '$lib/assistant/export';
  import {
    setAssistantWorkspace,
    storeFor,
    type AssistantWorkspace,
  } from '$lib/assistant/workspace.svelte';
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
  const businessId = $derived(context?.business.id ?? '');
  const tenant = $derived(context ? tenantBase(context.business.type, context.business.slug) : '');
  const queryClient = useQueryClient();
  const client = browserStaffClient();

  // Status is read fresh (AI-FR-02). A provider outage is re-read with
  // backoff, 10 s doubling to 60 s (§5.8).
  let providerRetries = 0;
  const status = createQuery(() => ({
    queryKey: agentKeys.status(businessId),
    queryFn: () => fetchAgentStatus(client, businessId),
    enabled: !!access?.allowed && !!businessId,
    staleTime: 0,
    retry: false,
    refetchInterval: (query: { state: { data?: AgentStatus } }) => {
      const s = query.state.data;
      if (s && !s.ready && s.code === 'NO_PROVIDER') {
        providerRetries += 1;
        return Math.min(60_000, 10_000 * 2 ** (providerRetries - 1));
      }
      providerRetries = 0;
      return false;
    },
  }));

  // `navigator.onLine`, kept live (§5.8 offline).
  // Node has a `navigator` without `onLine`: only an explicit false is offline.
  let online = $state(typeof navigator === 'undefined' || navigator.onLine !== false);
  $effect(() => {
    const up = () => (online = true);
    const down = () => (online = false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  });

  const store = $derived(storeFor(businessId, queryClient));
  const ready = $derived(status.data?.ready ? status.data : null);

  const workspace: AssistantWorkspace = {
    get businessId() {
      return businessId;
    },
    get businessName() {
      return context?.business.name ?? '';
    },
    get tenant() {
      return tenant;
    },
    get role() {
      return access?.role ?? '';
    },
    get canManage() {
      return status.data?.canManage ?? access?.canManage ?? false;
    },
    get enabledFeatures() {
      return access?.enabledFeatures ?? [];
    },
    get timezone() {
      return ready?.locale.timezone || context?.business.timezone || '';
    },
    get currency() {
      return ready?.locale.currency || context?.business.currency || '';
    },
    client,
    get store() {
      return store;
    },
    get status() {
      return status.data ?? null;
    },
    get statusError() {
      return status.error ?? null;
    },
    get online() {
      return online;
    },
    supportEmail: env.PUBLIC_SUPPORT_EMAIL,
    async refreshStatus() {
      await status.refetch();
    },
    async refreshSessions() {
      await queryClient.invalidateQueries({ queryKey: [...agentKeys.all(businessId), 'sessions'] });
    },
  };
  setAssistantWorkspace(workspace);

  const activeId = $derived(page.params.sessionId ?? null);

  // Shortcuts n, e, / outside editable elements (AI-FR-10); none destructive.
  function editable(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
  }
  async function exportCurrent() {
    if (!activeId) return;
    let pageData: Awaited<ReturnType<typeof fetchAgentSession>>;
    try {
      pageData = await fetchAgentSession(client, businessId, activeId);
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
