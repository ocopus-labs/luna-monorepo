<script lang="ts">
  import Wrench from '@lucide/svelte/icons/wrench';
  import { safeReturnTo } from '@ocopus/client-core';
  import { Button } from '@ocopus/ui';
  import { page } from '$app/state';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';

  // The probe/back-off loop (FND-FR-26) lands with the maintenance work; this
  // page already returns only to a safe path.
  const returnTo = $derived(safeReturnTo(page.url.searchParams.get('returnTo')));
</script>

<svelte:head><title>Down for maintenance</title></svelte:head>

<StatusScreen
  icon={Wrench}
  title="We'll be right back"
  message="We're doing some maintenance. Your data is safe; please try again in a few minutes."
>
  {#snippet actions()}
    <Button href={returnTo}>Try again</Button>
  {/snippet}
</StatusScreen>
