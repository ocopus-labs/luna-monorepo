<script lang="ts">
  import '@fontsource-variable/inter';
  import '../app.css';
  import type { Snippet } from 'svelte';
  import { createQueryClient } from '@ocopus/client-core';
  import { QueryClientProvider } from '@ocopus/client-core/svelte';
  import { Toaster } from '@ocopus/ui';
  import { DEFAULT_BUSINESS_PALETTE } from '@ocopus/domain/browser';
  import { browser } from '$app/environment';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';

  let { children }: { children: Snippet } = $props();

  // One client per browser tab; on the server every request renders with its
  // own, so nothing is shared between users (no shared GET cache, §6).
  // Client navigation keeps <html data-palette> in step with the page: the
  // business's palette inside it, the default elsewhere (the server sets the
  // first paint).
  $effect(() => {
    const palette = (page.data as { palette?: string }).palette ?? DEFAULT_BUSINESS_PALETTE;
    const asked = page.url.searchParams.get('palette');
    document.documentElement.dataset.palette = import.meta.env.DEV && asked ? asked : palette;
  });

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
