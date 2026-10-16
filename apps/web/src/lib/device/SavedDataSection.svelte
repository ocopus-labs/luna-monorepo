<script lang="ts">
  import { fetchBusinesses, queryKeys, resetReadFreshness } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, Field, Icon, Skeleton, Switch, toast } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
  import { localAdapter, localDegraded, readCache } from '$lib/local/store';
  import { browserStaffClient } from '$lib/session/staff';
  import { publicEnv } from '$lib/env';
  import { IS_SPA } from '$lib/platform';
  import { clearServiceWorkerRuntime } from '$lib/pwa/clear-runtime';
  import { forgetImageRefs, photoPrefetchEnabled, setPhotoPrefetch } from '$lib/pwa/offline-images';
  import { deviceProfile, readShared } from '$lib/device/profile.svelte';
  import { offlineReadiness, readinessText } from '$lib/offline/readiness.svelte';

  /**
   * Account › This device › Saved data (read-layer-brief §4.9, D-R14): how
   * much this device keeps per business, whether the browser may clear it,
   * and "Clear saved data". There are no size limits in the app: entries go
   * when they expire, when a business isn't opened for 30 days, or here.
   * Clearing is harmless: the next open downloads again (A1).
   */
  const client = browserStaffClient();
  const businesses = createQuery(() => ({
    queryKey: queryKeys.account.businesses(),
    queryFn: () => fetchBusinesses(client),
  }));
  const nameOf = (id: string) =>
    businesses.data?.find((b) => b.id === id)?.name ?? 'A business you left';

  interface Row {
    businessId: string;
    bytes: number;
  }
  let rows = $state<Row[] | null>(null);
  let quota = $state<{ usage: number; quota: number; persisted: boolean } | null>(null);
  let kind = $state<string>('memory');
  let degraded = $state(false);
  let busy = $state<string | null>(null);
  let failed = $state(false);

  async function refresh() {
    try {
      const adapter = await localAdapter();
      degraded = await localDegraded();
      kind = adapter?.kind ?? 'memory';
      // Optional detail (one sentence): a browser that won't estimate just omits it.
      quota = adapter ? await adapter.quota().catch(() => null) : null;
      const usage = readCache ? await readCache.usageByBusiness() : [];
      rows = usage
        .filter((u) => u.usage.entries > 0)
        .map((u) => ({ businessId: u.businessId, bytes: u.usage.bytes }));
      failed = false;
    } catch {
      failed = true;
      rows = [];
    }
  }
  onMount(() => void refresh());

  // "Ready for offline" (OFF-04): whether the business this till is paired
  // to has what the offline screens need saved, and since when. The tenant
  // shell saves it in the background whenever the business opens online.
  const shared = IS_SPA ? readShared() : null;
  // OFF-04b: a personal device (an owner's or manager's own phone or tablet)
  // gets the same line for the business it last opened.
  const readyBusiness = $derived(
    shared?.business ?? (IS_SPA ? (deviceProfile.personal?.lastBusiness ?? null) : null),
  );
  const sharedId = $derived(readyBusiness?.id ?? null);
  // What the business shell last found (it saves in the background whenever
  // the business opens online); this page sits outside the business shell.
  const readiness = $derived(
    sharedId
      ? (offlineReadiness.byBusiness[sharedId] ?? offlineReadiness.remembered(sharedId))
      : undefined,
  );

  function size(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  const native = $derived(kind === 'tauri-sqlite' || kind === 'capacitor-sqlite');
  const total = $derived((rows ?? []).reduce((sum, r) => sum + r.bytes, 0));

  // "Save menu photos for offline use" (§7.4): the staff web app's service
  // worker keeps menu photos; the native apps have no worker (READ-10).
  const photosHere = !IS_SPA && !!publicEnv().PUBLIC_CLOUDINARY_CLOUD_NAME;
  let savePhotos = $state(photoPrefetchEnabled());
  function changePhotos(on: boolean) {
    savePhotos = on;
    setPhotoPrefetch(on);
  }

  async function clear(scope: { businessId: string } | 'all') {
    if (!readCache) return;
    busy = scope === 'all' ? 'all' : scope.businessId;
    try {
      await readCache.clear(scope);
      if (scope === 'all') {
        resetReadFreshness();
        // Every saved photo too (§4.9); they download again when shown.
        await clearServiceWorkerRuntime();
      } else {
        resetReadFreshness(scope.businessId);
        // Photos only this business referenced go with it (§4.9).
        const userId = readCache.currentUser;
        if (userId) forgetImageRefs(userId, scope.businessId);
      }
      toast.success('Saved data cleared', {
        description: 'It downloads again the next time those screens open.',
      });
      await refresh();
    } catch {
      toast.error('Couldn’t clear saved data', { description: 'Try again.' });
    } finally {
      busy = null;
    }
  }
</script>

<SettingsSection
  id="device-saved-data"
  title="Saved data"
  description="Menus, tables and open orders kept on this device so the till and kitchen screen open instantly and ride out a dropped connection. Nothing about your customers is saved."
>
  {#if rows === null}
    <div class="flex items-start gap-3" aria-hidden="true">
      <Skeleton class="mt-0.5 size-5 shrink-0 rounded-full" />
      <div class="flex flex-col gap-1.5">
        <Skeleton class="h-5 w-48" />
        <Skeleton class="h-4 w-64" />
      </div>
    </div>
  {:else if failed}
    <Alert tone="warning">Couldn’t read what this device has saved.</Alert>
  {:else if degraded}
    <div class="flex items-start gap-3">
      <Icon name="info" class="mt-0.5 shrink-0 text-muted-foreground" />
      <p class="text-sm text-pretty text-muted-foreground">
        This browser doesn’t let {native ? 'the app' : 'sites'} save data (a private window, or storage
        is turned off), so screens load from the network each time.
      </p>
    </div>
  {:else}
    <div class="flex items-start gap-3">
      <Icon name={native ? 'lock' : 'security'} class="mt-0.5 shrink-0 text-muted-foreground" />
      <div class="flex min-w-0 flex-col gap-0.5">
        <p class="text-sm font-medium text-foreground">
          {rows.length === 0
            ? 'Nothing saved yet'
            : `${size(total)} saved for ${rows.length === 1 ? '1 business' : `${rows.length} businesses`}`}
        </p>
        <p class="text-sm text-pretty text-muted-foreground">
          {#if native}
            Kept in the app’s encrypted storage on this device.
          {:else if quota && !quota.persisted}
            Encrypted on this device. This browser may clear it when space runs low.
          {:else}
            Encrypted on this device.
          {/if}
          {#if quota && quota.usage > 0 && !native}
            This site uses {size(quota.usage)} of the browser’s storage in all.
          {/if}
        </p>
      </div>
    </div>

    {#if readyBusiness && (shared || readiness)}
      <div
        class="flex items-start gap-3"
        data-offline-readiness={readiness?.ready ? 'ready' : 'not-ready'}
      >
        <Icon
          name={readiness?.ready ? 'check-circle' : 'time'}
          class="mt-0.5 shrink-0 {readiness?.ready ? 'text-success' : 'text-muted-foreground'}"
        />
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">
            {readinessText(readiness, undefined)}
          </p>
          <p class="text-sm text-pretty text-muted-foreground">
            {#if shared}
              {shared.business.name}: the menu, tables and open orders this till needs without the
              internet. It saves again every time the business opens online.
            {:else}
              {readyBusiness.name}: what this device shows without the internet (for owners and
              managers, today’s figures too). It saves again every time the business opens online.
            {/if}
          </p>
        </div>
      </div>
    {/if}

    {#if rows.length > 0}
      <ul class="divide-y border-y">
        {#each rows as row (row.businessId)}
          <li class="flex items-center justify-between gap-4 py-3">
            <div class="flex min-w-0 flex-col">
              <span class="truncate text-sm font-medium text-foreground"
                >{nameOf(row.businessId)}</span
              >
              <span class="text-sm text-muted-foreground tabular-nums">{size(row.bytes)}</span>
            </div>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Clear saved data for {nameOf(row.businessId)}"
              loading={busy === row.businessId}
              disabled={busy !== null}
              onclick={() => clear({ businessId: row.businessId })}
            >
              Clear
            </Button>
          </li>
        {/each}
      </ul>
      <Button
        variant="outline"
        class="self-start"
        loading={busy === 'all'}
        disabled={busy !== null}
        onclick={() => clear('all')}
      >
        Clear all saved data
      </Button>
    {/if}
    {#if photosHere}
      <Field.Root
        orientation="horizontal"
        class="flex-nowrap items-start justify-between gap-6 border-t pt-4"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label>Save menu photos for offline use</Field.Label>
          <Field.Description
            >On this device. Photos download on Wi-Fi when the menu changes, never with Data Saver
            on.</Field.Description
          >
        </div>
        <Switch bind:checked={() => savePhotos, changePhotos} class="mt-0.5" />
      </Field.Root>
    {/if}
    {#if readCache && !readCache.enabled && readCache.currentUser}
      <Alert tone="info">Nothing is saved on this device during a support session.</Alert>
    {/if}
  {/if}
</SettingsSection>
