<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { page } from '$app/state';
  import ImportWizard from '$lib/import/ImportWizard.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';

  /**
   * Settings › Import (RX-16): spreadsheet import of products, opening
   * stock, suppliers and customers. `?kind=items` (the Products page's
   * Import button) opens on that kind. The shell shows the restricted notice
   * to roles below manager.
   */
  const ws = settingsWorkspace();
</script>

<svelte:head><title>{m.import_title()} · {ws.name}</title></svelte:head>

{#key ws.businessId}
  <ImportWizard {ws} initialKind={page.url.searchParams.get('kind')} />
{/key}
