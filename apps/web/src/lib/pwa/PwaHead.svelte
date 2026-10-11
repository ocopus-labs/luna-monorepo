<script lang="ts">
  import { publicEnv } from '$lib/env';
  import { APPLE_TOUCH_ICON } from './manifest';

  /**
   * The install links (pwa-brief §4.2, PWA-03): only on staff pages and the
   * login page, so the browser never offers install on guest, store, public,
   * display or tracker pages.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
</script>

<svelte:head>
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="apple-touch-icon" href={APPLE_TOUCH_ICON} />
  <meta name="apple-mobile-web-app-title" content={appName} />
</svelte:head>
