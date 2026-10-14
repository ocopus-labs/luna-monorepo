<script lang="ts">
  import type { Snippet } from 'svelte';
  import ImpersonationBanner from '$lib/shell/ImpersonationBanner.svelte';
  import PwaRoot from '$lib/pwa/PwaRoot.svelte';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { bindReadSession, watchReadCache } from '$lib/local/read-session';
  import { watchImageRefs } from '$lib/pwa/offline-images';
  import { readTelemetry, startReadTelemetry } from '$lib/local/telemetry';
  import type { LayoutProps } from './$types';

  // The support-session banner (pa19) sits above every protected shell:
  // account, business, POS/KDS and the admin console. The PWA layer (the
  // manifest, the service worker, updates, install) is staff-only too.
  let { data, children }: LayoutProps & { children: Snippet } = $props();

  // The device read cache belongs to this user (read-layer-brief §9.1);
  // support sessions and the platform console never persist (§4.4).
  // Bound before any child screen's query runs (not in an effect), and again
  // if the session changes under this layout.
  const queryClient = useQueryClient();
  const bind = () =>
    bindReadSession(data.user.id, {
      impersonated: !!data.impersonatedBy,
      superAdmin: data.user.role === 'super_admin',
      offline: !!data.offline,
    });
  bind();
  watchReadCache(queryClient);
  // The staff image cache: what the data references, and the menu prefetch
  // (read-layer-brief §7.3/§7.4). A no-op without a service worker.
  watchImageRefs(
    queryClient,
    () => data.user.id,
    (outcome) => {
      readTelemetry?.count('prefetch.urls', outcome.fetched);
      if (outcome.skip) readTelemetry?.count('prefetch.skipped', 1);
    },
  );
  startReadTelemetry();
  $effect.pre(bind);
</script>

<PwaRoot userId={data.user.id} />
{#if data.impersonation}
  <ImpersonationBanner session={data.impersonation} />
{/if}
{@render children()}
