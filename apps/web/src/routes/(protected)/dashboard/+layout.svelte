<script lang="ts">
  import type { Snippet } from 'svelte';
  import AccountShell from '$lib/account/AccountShell.svelte';
  import type { LayoutProps } from './$types';

  // Every `/dashboard/*` page is the signed-in user's own space (PRD 01).
  let { data, children }: LayoutProps & { children: Snippet } = $props();
</script>

<AccountShell user={data.user} deletion={data.deletion}>
  {@render children()}
</AccountShell>
