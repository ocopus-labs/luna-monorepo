<script lang="ts">
  import { Button } from '@ocopus/ui';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { stateForCode } from './states';
  import { assistantWorkspace } from './workspace.svelte';

  /** A whole-page assistant state by code (assistant brief §5.8). */
  interface Props {
    code: string;
    onRetry?: () => void;
    retrying?: boolean;
  }

  let { code, onRetry, retrying = false }: Props = $props();
  const ws = assistantWorkspace();
  const view = $derived(stateForCode(code, ws));
</script>

<div data-testid="assistant-state" data-code={view.code}>
  <StateNotice title={view.title} body={view.body} icon={view.icon}>
    {#snippet actions()}
      {#if view.retry && onRetry}
        <Button variant="outline" loading={retrying} onclick={() => onRetry?.()}>Retry</Button>
      {:else if view.action}
        <Button variant="outline" href={view.action.href}>{view.action.label}</Button>
      {/if}
    {/snippet}
  </StateNotice>
  {#if view.code === 'UNKNOWN'}
    <p class="text-xs text-muted-foreground">Code: {view.code}</p>
  {/if}
</div>
