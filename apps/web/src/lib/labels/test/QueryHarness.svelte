<script lang="ts">
  import { QueryClientProvider } from '@ocopus/client-core/svelte';
  import type { Component } from 'svelte';
  import type { createQueryClient } from '@ocopus/client-core';

  type QueryClient = ReturnType<typeof createQueryClient>;

  /** Tests only: renders a component inside a QueryClientProvider. */
  let {
    client,
    component: C,
    props,
  }: {
    client: QueryClient;
    component: Component<Record<string, unknown>>;
    props: Record<string, unknown>;
  } = $props();
</script>

<QueryClientProvider {client}><C {...props} /></QueryClientProvider>
