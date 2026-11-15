<script lang="ts">
  import { QueryClientProvider } from '@ocopus/client-core/svelte';
  import type { createQueryClient } from '@ocopus/client-core';
  import ClockInPrompt from '../ClockInPrompt.svelte';

  /** Tests only: the prompt inside a QueryClientProvider, its `gate` handed out. */
  let {
    client,
    enabled,
    onReady,
  }: {
    client: ReturnType<typeof createQueryClient>;
    enabled: boolean;
    onReady: (gate: (action: () => void) => boolean) => void;
  } = $props();
  let prompt = $state<ReturnType<typeof ClockInPrompt> | null>(null);
  $effect(() => {
    if (prompt) onReady((a) => prompt!.gate(a));
  });
</script>

<QueryClientProvider {client}>
  <ClockInPrompt bind:this={prompt} businessId="b-1" timezone="Asia/Kolkata" {enabled} />
</QueryClientProvider>
