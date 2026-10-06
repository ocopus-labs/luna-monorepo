<script lang="ts">
  import '@fontsource-variable/inter';
  import '../app.css';
  import type { Snippet } from 'svelte';
  import { createQueryClient } from '@ocopus/client-core';
  import { QueryClientProvider } from '@ocopus/client-core/svelte';
  import { Toaster } from '@ocopus/ui';
  import { browser } from '$app/environment';
  import { publicEnv } from '$lib/env';

  let { children }: { children: Snippet } = $props();

  // One client per browser tab; on the server every request renders with its
  // own, so nothing is shared between users (no shared GET cache, §6).
  const queryClient = createQueryClient({
    defaultOptions: { queries: { enabled: browser } },
  });
</script>

<svelte:head>
  <title>{publicEnv().PUBLIC_APP_NAME}</title>
</svelte:head>

<QueryClientProvider client={queryClient}>
  {@render children()}
  <Toaster />
</QueryClientProvider>
