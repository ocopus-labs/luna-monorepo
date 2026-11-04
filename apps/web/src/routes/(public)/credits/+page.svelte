<script lang="ts">
  import { BRAND } from '@ocopus/brand';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';

  // Attribution the licences require (THIRD_PARTY_NOTICES.md).
  const appName = publicEnv().PUBLIC_APP_NAME;
</script>

<svelte:head><title>{m.pwa_credits_page_title({ app: appName })}</title></svelte:head>

<!-- The licence attributions (names, authors, licence titles) stay as the
     licences word them, in English, in every language; only the page's own
     words are translated. -->
<div class="mx-auto flex min-h-dvh max-w-2xl flex-col gap-10 px-6 py-8 sm:py-12">
  <a
    href="/"
    class="-m-1 self-start rounded-lg p-1"
    aria-label={m.pwa_credits_home({ app: appName })}
  >
    <Brand name={appName} />
  </a>
  <main class="flex flex-col gap-8">
    <h1 class="text-2xl font-semibold tracking-tight text-foreground">{m.pwa_credits_title()}</h1>
    <dl class="flex flex-col divide-y border-y">
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">{m.pwa_credits_icons()}</dt>
        <!-- i18n-ignore-start -->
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
        <!-- i18n-ignore-end -->
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">{m.pwa_credits_typeface()}</dt>
        <!-- i18n-ignore-start -->
        <dd class="text-sm leading-6 text-muted-foreground">
          Inter by Rasmus Andersson, and Noto Sans Devanagari by the Noto Project Authors, under the
          SIL Open Font License 1.1.
        </dd>
        <!-- i18n-ignore-end -->
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">{m.pwa_credits_wordmark()}</dt>
        <!-- i18n-ignore-start -->
        <dd class="text-sm leading-6 text-muted-foreground">
          Drawn from Comfortaa by Johan Aakerlund, under the SIL Open Font License 1.1.
        </dd>
        <!-- i18n-ignore-end -->
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">{m.pwa_credits_charts()}</dt>
        <!-- i18n-ignore-start -->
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
        <!-- i18n-ignore-end -->
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">{m.pwa_credits_maps()}</dt>
        <!-- i18n-ignore-start -->
        <dd class="text-sm leading-6 text-muted-foreground">
          India's state, union territory and district boundaries are the
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://onlinemaps.surveyofindia.gov.in">Survey of India</a
          >'s, as republished by the
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://github.com/ramSeraph/indian_admin_boundaries">DataMeet</a
          >
          community under CC0 1.0. Other countries are from
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://www.naturalearthdata.com">Natural Earth</a
          >
          (India's point of view), in the public domain.
        </dd>
        <dd class="text-sm leading-6 text-muted-foreground">
          Street maps by
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://www.mapbox.com/about/maps/">Mapbox</a
          >, drawn with Mapbox GL JS under the
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://www.mapbox.com/legal/tos">Mapbox Terms of Service</a
          >, with India's boundaries shown as India depicts them; map data ©
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://www.openstreetmap.org/copyright">OpenStreetMap</a
          >
          contributors, under the Open Database License. Without Mapbox, maps are drawn with Leaflet
          (BSD 2-Clause) on OpenStreetMap tiles.
        </dd>
        <!-- i18n-ignore-end -->
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">{m.pwa_credits_analytics()}</dt>
        <!-- i18n-ignore-start -->
        <dd class="text-sm leading-6 text-muted-foreground">
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://github.com/PostHog/posthog-js">posthog-js</a
          >
          by PostHog, portions by Mixpanel, under the Apache License 2.0, with fflate by Arjun Barrett
          under the MIT licence.
        </dd>
        <!-- i18n-ignore-end -->
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">{m.pwa_credits_scanning()}</dt>
        <!-- i18n-ignore-start -->
        <dd class="text-sm leading-6 text-muted-foreground">
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://github.com/Sec-ant/zxing-wasm">zxing-wasm</a
          >
          by Ze-Zheng Wu under the MIT licence, wrapping
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://github.com/zxing-cpp/zxing-cpp">zxing-cpp</a
          >
          under the Apache License 2.0.
        </dd>
        <!-- i18n-ignore-end -->
      </div>
      <div class="flex flex-col gap-1 py-4">
        <dt class="text-sm font-medium text-foreground">{m.pwa_credits_products()}</dt>
        <!-- i18n-ignore-start -->
        <dd class="text-sm leading-6 text-muted-foreground">
          Product names, brands, sizes and photos suggested on scan come from
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://world.openfoodfacts.org">Open Food Facts</a
          >,
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://world.openbeautyfacts.org">Open Beauty Facts</a
          >
          and
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://world.openproductsfacts.org">Open Products Facts</a
          >, by their contributors. The data is available under the
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://opendatacommons.org/licenses/odbl/1-0/">Open Database License</a
          >
          and the photos under
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA 3.0</a
          >.
        </dd>
        <!-- i18n-ignore-end -->
      </div>
    </dl>
    <p class="text-sm text-muted-foreground">
      {m.pwa_credits_by({ app: appName, company: BRAND.company })}
    </p>
  </main>
</div>
