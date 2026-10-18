<script lang="ts">
  import { BRAND } from '@ocopus/brand';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';

  // Attribution the licences require (THIRD_PARTY_NOTICES.md).
  const appName = publicEnv().PUBLIC_APP_NAME;
</script>

<svelte:head><title>Credits · {appName}</title></svelte:head>

<div class="mx-auto flex min-h-dvh max-w-2xl flex-col gap-10 px-6 py-8 sm:py-12">
  <a href="/" class="-m-1 self-start rounded-lg p-1" aria-label="{appName} home">
    <Brand name={appName} />
  </a>
  <main class="flex flex-col gap-8">
    <h1 class="text-2xl font-semibold tracking-tight text-foreground">Credits</h1>
    <dl class="flex flex-col divide-y border-y">
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">Icons</dt>
        <dd class="text-sm leading-6 text-muted-foreground">
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://www.figma.com/community/file/1166831539721848736">Solar</a
          >
          by 480 Design, used under
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a
          >.
        </dd>
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">Typeface</dt>
        <dd class="text-sm leading-6 text-muted-foreground">
          Inter by Rasmus Andersson, and Noto Sans Devanagari by the Noto Project Authors, under the
          SIL Open Font License 1.1.
        </dd>
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">Wordmark</dt>
        <dd class="text-sm leading-6 text-muted-foreground">
          Drawn from Comfortaa by Johan Aakerlund, under the SIL Open Font License 1.1.
        </dd>
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">Charts</dt>
        <dd class="text-sm leading-6 text-muted-foreground">
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://github.com/mielsense/evilcharts-sv">EvilCharts SV</a
          >
          by miel, a port of EvilCharts by Gurbinder, under the MIT licence, sets their look; they are
          drawn with
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://echarts.apache.org">Apache ECharts</a
          >, under the Apache License 2.0.
        </dd>
      </div>
    </dl>
    <p class="text-sm text-muted-foreground">{appName} by {BRAND.company}</p>
  </main>
</div>
