<script lang="ts">
  import type { Snippet } from 'svelte';
  import AccountShell from '$lib/account/AccountShell.svelte';
  import type { LayoutProps } from './$types';

  // The brand list and the create wizard are the user's own space (RX-38),
  // like `/dashboard`: they sit in the account shell, outside any brand.
  let { data, children }: LayoutProps & { children: Snippet } = $props();
</script>

<AccountShell user={data.user} deletion={data.deletion}>
  {@render children()}
</AccountShell>
