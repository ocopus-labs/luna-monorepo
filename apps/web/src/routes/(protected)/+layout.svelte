<script lang="ts">
  import type { Snippet } from 'svelte';
  import ImpersonationBanner from '$lib/shell/ImpersonationBanner.svelte';
  import type { LayoutProps } from './$types';

  // The support-session banner (pa19) sits above every protected shell:
  // account, business, POS/KDS and the admin console.
  let { data, children }: LayoutProps & { children: Snippet } = $props();
</script>

{#if data.impersonation}
  <ImpersonationBanner session={data.impersonation} />
{/if}
{@render children()}
