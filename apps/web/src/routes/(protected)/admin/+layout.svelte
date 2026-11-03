<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import AdminShell from '$lib/admin/AdminShell.svelte';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps & { children: Snippet } = $props();

  // The admin console is English only (user 2026-11-03), whatever this
  // device or person chose: the shared parts' own words (pager, empty
  // states, charts) follow it. The server renders it in English too
  // (`pinAdminLocale` in hooks.server.ts).
  i18n.enterAdmin();
  onDestroy(() => i18n.leaveAdmin());
</script>

<AdminShell
  user={data.user}
  maintenance={data.maintenance}
  twoFactorBlocked={data.twoFactorBlocked}
>
  {@render children()}
</AdminShell>
