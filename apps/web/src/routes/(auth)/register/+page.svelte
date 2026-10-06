<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import { Button } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';

  // Placeholder in the auth frame; registration is PRD 01.
  const appName = publicEnv().PUBLIC_APP_NAME;
</script>

<svelte:head><title>Create an account · {appName}</title></svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-2">
    <h1 class="text-2xl font-semibold tracking-tight text-foreground">Create an account</h1>
    <p class="text-sm text-muted-foreground">Sign-up opens soon.</p>
  </div>
  <Button href="/login" variant="outline"><ArrowLeft /> Back to sign in</Button>
</div>
