<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import {
    exportPagePath,
    stashExportToken,
    tokenFromHash,
  } from '$lib/account/privacy/export-link';

  /**
   * The emailed data-export link lands here, signed in or not. The token is
   * in the fragment (never sent to a server); this keeps it in the tab and
   * goes to the signed-in download page, through sign-in if needed.
   */
  const id = $derived(page.params.id ?? '');

  onMount(() => {
    const token = tokenFromHash(window.location.hash);
    if (token) stashExportToken(sessionStorage, id, token);
    // Drop the fragment from the address bar and history either way.
    void goto(exportPagePath(id), { replaceState: true });
  });
</script>

<svelte:head><meta name="referrer" content="no-referrer" /></svelte:head>

<p
  class="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground"
  aria-live="polite"
>
  <Icon name="download" size={16} />
  {m.account_privacy_export_downloading()}
</p>
