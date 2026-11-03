<script lang="ts">
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { stateForCode } from './states';
  import { assistantWorkspace } from './workspace.svelte';

  /**
   * A whole-page assistant state by code (assistant brief §5.8), on the
   * shared `PageEmpty` (archetypes §5): plan or switched off = `locked`, the
   * role = `restricted`; a transient failure offers Retry.
   */
  interface Props {
    code: string;
    onRetry?: () => void;
    retrying?: boolean;
    /** Whole page: a hatched sketch of a conversation beside the words. */
    preview?: boolean;
  }

  let { code, onRetry, retrying = false, preview = false }: Props = $props();
  const ws = assistantWorkspace();
  const view = $derived(stateForCode(code, ws));
  const showPreview = $derived(preview && view.kind !== 'restricted' && view.kind !== 'error');
  const kind = $derived(view.kind === 'restricted' ? 'restricted' : 'locked');
</script>

{#snippet sketch()}
  <div class="flex flex-col gap-4 rounded-2xl border border-dashed p-6">
    <span class="ml-auto block h-9 w-56 rounded-2xl hatch text-border"></span>
    <div class="flex flex-col gap-2">
      <span class="block h-3 w-4/5 rounded bg-border/70"></span>
      <span class="block h-3 w-3/5 rounded bg-border/70"></span>
    </div>
    <div class="flex h-16 items-end gap-1.5">
      {#each [5, 8, 6, 9, 4, 7, 10] as h, i (i)}
        <span class="block flex-1 rounded-[3px] hatch text-border" style="height: {h * 10}%"></span>
      {/each}
    </div>
    <span class="ml-auto block h-9 w-40 rounded-2xl hatch text-border"></span>
    <span class="block h-11 rounded-xl border border-dashed"></span>
  </div>
{/snippet}

<div data-testid="assistant-state" data-code={view.code}>
  <PageEmpty
    {kind}
    title={view.title}
    description={view.body}
    icon={view.icon}
    action={view.retry && onRetry
      ? {
          label: retrying ? m.ai_u4_checking() : m.ai_u4_retry(),
          onclick: () => onRetry?.(),
          icon: 'refresh',
        }
      : view.action
        ? { label: view.action.label, href: view.action.href }
        : null}
    preview={showPreview ? sketch : undefined}
  />
</div>
