<script lang="ts">
  import { Button } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';

  // `public` route class (FND-FR-20): no staff or customer session is consulted.
  const appName = publicEnv().PUBLIC_APP_NAME;
</script>

<svelte:head><title>{appName}</title></svelte:head>

<main class="flex min-h-dvh flex-col bg-background">
  <header class="flex h-16 items-center justify-between px-6">
    <Brand name={appName} />
    <Button href="/login" variant="outline">Sign in</Button>
  </header>
  <section class="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
    <h1 class="max-w-2xl text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
      Run your restaurant from one place
    </h1>
    <p class="max-w-xl text-lg text-muted-foreground">
      Point of sale, orders, kitchen display, tables and online ordering, built for Indian
      restaurants, cafes and bars.
    </p>
    <div class="flex flex-wrap justify-center gap-3">
      <Button href="/login" size="lg">Sign in</Button>
    </div>
  </section>
</main>
