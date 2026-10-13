<script lang="ts">
  import type { Snippet } from 'svelte';
  import ImpersonationBanner from '$lib/shell/ImpersonationBanner.svelte';
  import PwaRoot from '$lib/pwa/PwaRoot.svelte';
  import type { LayoutProps } from './$types';

  // The support-session banner (pa19) sits above every protected shell:
  // account, business, POS/KDS and the admin console. The PWA layer (the
  // manifest, the service worker, updates, install) is staff-only too.
  let { data, children }: LayoutProps & { children: Snippet } = $props();
</script>

<PwaRoot userId={data.user.id} />
{#if data.impersonation}
  <ImpersonationBanner session={data.impersonation} />
{/if}
{@render children()}
