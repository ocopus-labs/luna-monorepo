<script lang="ts">
  import '@fontsource-variable/inter';
  import '$lib/i18n/devanagari.css';
  import '../app.css';
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import {
    createQueryClient,
    detectRuntime,
    loadErrorMessages,
    shouldRetryQuery,
  } from '@ocopus/client-core';
  import { reachability } from '$lib/offline/reachability.svelte';
  import { QueryClientProvider } from '@ocopus/client-core/svelte';
  import { ErrorState, Toaster } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { DEFAULT_BUSINESS_PALETTE } from '@ocopus/domain/browser';
  import { browser } from '$app/environment';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import ClientTooOld from '$lib/native/ClientTooOld.svelte';
  import { appLock, appLockAvailable } from '$lib/device/app-lock.svelte';
  import { IS_SPA } from '$lib/platform';
  import { rememberBootPalette, themeMode } from '$lib/shell/theme';
  import { i18n } from '$lib/i18n/locale.svelte';

  let { children }: { children: Snippet } = $props();
  const androidApp = browser && IS_SPA && detectRuntime() === 'capacitor-android';

  // One client per browser tab; on the server every request renders with its
  // own, so nothing is shared between users (no shared GET cache, §6).
  // Client navigation keeps <html data-palette> in step with the page: the
  // business's palette inside it, the default elsewhere (the server sets the
  // first paint).
  $effect(() => {
    const business = (page.data as { palette?: string }).palette;
    const palette = business ?? DEFAULT_BUSINESS_PALETTE;
    const asked = page.url.searchParams.get('palette');
    document.documentElement.dataset.palette = import.meta.env.DEV && asked ? asked : palette;
    // The SPA boots in the last business palette (no server paints it).
    if (IS_SPA && business) rememberBootPalette(business);
    // A guest page's accent, forced mode and heading font (GC2); leaving one
    // takes them off again and hands the page back to the device's theme.
    // The server painted the first response, so this only matters on client
    // navigation: the module loads only when there is something to sync.
    const root = document.documentElement;
    const theme = page.data.guestTheme;
    if (theme || root.matches('[data-guest-theme],[data-guest-font],[data-guest-accent]')) {
      void import('$lib/store/guest-theme').then(({ syncGuestRoot }) =>
        syncGuestRoot(root, page.data.guestTheme, () => {
          const mode = themeMode();
          return (
            mode === 'dark' ||
            (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
          );
        }),
      );
    }
  });

  // The Android app (NAT-03): back button, App Links and bar colours. A
  // lazy chunk, loaded only inside the app; the web build never fetches it.
  onMount(() => {
    // The UI language (i18n): settle this device's chain, <html lang> and the
    // server's cookie. Messages re-render from the rune; nothing re-mounts.
    i18n.start();
    // API error sentences in the UI language: their own chunk (errors are
    // never the first paint), loaded now so it is in before any failure.
    void loadErrorMessages();
    if (IS_SPA && detectRuntime() === 'capacitor-android') {
      void import('$lib/native/capacitor').then((native) => native.startCapacitorShell());
    }
    // The Windows desktop app (TAURI-04): deep links, kiosk.
    if (IS_SPA && detectRuntime() === 'tauri') {
      void import('$lib/native/tauri').then((native) => native.startTauriShell());
    }
    // Device PINs and the lock (TAURI-04, OFF-02c), in both apps.
    if (appLockAvailable()) void appLock.refresh().catch(() => undefined);
    // The SPA with the bearer session: export links are fetched and saved,
    // not followed (they'd arrive without a cookie). The web never installs it.
    // Lazy: the lock screen and the download hook pull in the offline stack
    // and the bearer transport, which the first paint never needs (perf plan
    // §2.6.1).
    if (!IS_SPA) return;
    let uninstall: (() => void) | undefined;
    let gone = false;
    void import('$lib/files/save').then(({ installApiDownloads }) => {
      if (!gone) uninstall = installApiDownloads();
    });
    return () => {
      gone = true;
      uninstall?.();
    };
  });

  // The app builds (OFF-04b): reads always run, so with the API unreachable
  // a screen settles at once on its saved copy or the calm "not saved on
  // this device yet" state, instead of a skeleton paused on
  // `navigator.onLine` or three backed-off retries.
  const queryClient = createQueryClient({
    defaultOptions: {
      queries: {
        enabled: browser,
        ...(IS_SPA && {
          networkMode: 'always' as const,
          retry: (failureCount: number, error: unknown) =>
            reachability.online && shouldRetryQuery(failureCount, error),
        }),
      },
    },
  });
</script>

<svelte:head>
  <title>{publicEnv().PUBLIC_APP_NAME}</title>
</svelte:head>

<QueryClientProvider client={queryClient}>
  {#if IS_SPA && appLock.locked && appLockAvailable()}
    <!-- Nothing renders behind the lock while its chunk loads. -->
    {#await import('$lib/device/DeviceLock.svelte') then { default: DeviceLock }}
      <DeviceLock />
    {:catch}
      <ErrorState
        class="min-h-dvh"
        title={m.error_other_title()}
        message={m.error_server_body_later()}
        onRetry={() => location.reload()}
      />
    {/await}
  {:else}
    {@render children()}
  {/if}
  <Toaster />
  {#if IS_SPA}<ClientTooOld />{/if}
  {#if androidApp}
    <!-- Why a permission is needed, before Android's own dialog (lazy: app only). -->
    {#await import('$lib/native/PermissionPrompt.svelte') then { default: PermissionPrompt }}
      <PermissionPrompt />
    {/await}
  {/if}
</QueryClientProvider>
