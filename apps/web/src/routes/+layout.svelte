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
  import { IS_SPA } from '$lib/platform';
  import { rememberBootPalette } from '$lib/shell/theme';

  let { children }: { children: Snippet } = $props();

  // One client per browser tab; on the server every request renders with its
  // own, so nothing is shared between users (no shared GET cache, §6).
  // Client navigation keeps <html data-palette> in step with the page: the
  // business's palette inside it, the default elsewhere (the server sets the
  // first paint).
  $effect(() => {
    const business = (page.data as { palette?: string }).palette;
    const palette = business ?? DEFAULT_BUSINESS_PALETTE;
    const asked = page.url.searchParams.get('palette');
    document.documentElement.dataset.palette = import.meta.env.DEV && asked ? asked : palette;
    // The SPA boots in the last business palette (no server paints it).
    if (IS_SPA && business) rememberBootPalette(business);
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
