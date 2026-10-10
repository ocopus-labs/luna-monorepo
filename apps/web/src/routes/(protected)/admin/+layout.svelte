<script lang="ts">
  import type { Snippet } from 'svelte';
  import AdminShell from '$lib/admin/AdminShell.svelte';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps & { children: Snippet } = $props();
</script>

<AdminShell
  user={data.user}
  maintenance={data.maintenance}
  twoFactorBlocked={data.twoFactorBlocked}
>
  {@render children()}
</AdminShell>
