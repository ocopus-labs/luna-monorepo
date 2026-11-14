<script lang="ts">
  import { i18n } from '$lib/i18n/locale.svelte';
  import { roleName } from '$lib/i18n/labels';
  import { verticalOf } from '@ocopus/domain/browser';
  import {
    detectRuntime,
    disposeAgentStores,
    posKeys,
    releaseBusiness,
    type PosMenuRaw,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import ApprovalAlerts from '$lib/orders/ApprovalAlerts.svelte';
  import ServiceCallAlerts from '$lib/service-calls/ServiceCallAlerts.svelte';
  import AssistantRoot from '$lib/assistant/AssistantRoot.svelte';
  import { assistantPanel } from '$lib/assistant/panel.svelte';
  import ContextOutcome from '$lib/shell/ContextOutcome.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import TenantShell from '$lib/shell/TenantShell.svelte';
  import { untrack } from 'svelte';
  import { afterNavigate, invalidateAll } from '$app/navigation';
  import { postImageRefs } from '$lib/pwa/offline-images';
  import { rememberOfflineSession, rememberShell } from '$lib/offline/session';
  import { offlineWrite } from '$lib/offline/write-gate.svelte';
  import { hubLink } from '$lib/hub/hub.svelte';
  import { hubReplica } from '$lib/hub/replica.svelte';
  import { offlineOutbox } from '$lib/offline/outbox.svelte';
  import { offlineFamilies, offlineReadiness } from '$lib/offline/readiness.svelte';
  import { probeApi } from '$lib/offline/probe';
  import { reachability } from '$lib/offline/reachability.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import { setOfflineView } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import { IS_SPA } from '$lib/platform';
  import { rememberWorkspaceAfterNavigation, seedRememberedWorkspace } from '$lib/pwa/remember';
  import { rememberAlertsBusiness } from '$lib/pwa/device-alerts.svelte';
  import { modeAvailability, modeNav, promptOnNavigation } from '$lib/device/mode';
  import { syncSharedDevice } from '$lib/device/pairing';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { useBusinessSignals } from '$lib/tenant/business-signals.svelte';
  import { reconcileBusinessLocal, wipeBusinessLocal } from '$lib/local/store';
  import { useBusinessAnalytics } from '$lib/analytics/staff.svelte';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps = $props();

  // OFF-04b: one offline state for every section below (the banner says it
  // once; a section without saved data is a calm notice, not an error).
  setOfflineView(offlineState);
  $effect.pre(() => {
    offlineState.zone = data.outcome === 'ok' ? data.context.business.timezone : null;
  });
  // The business's default staff language (i18n PR 5): the UI language for
  // a member who never chose one. Kept on this device after leaving.
  $effect.pre(() => {
    if (data.outcome === 'ok') i18n.setBusinessLocale(data.context.business.staffLanguage);
  });

  // Device modes (NAT-04, the app only): the mode puts its destinations
  // first in the bottom nav; nothing the role allows goes away. A shared
  // device checks in once per launch (a manager may have changed its mode);
  // a personal phone remembers the business it last opened for `/start`.
  $effect.pre(() => {
    if (IS_SPA) deviceProfile.load(data.user.id);
  });
  const shellNav = $derived.by(() => {
    if (data.outcome !== 'ok') return null;
    const { business } = data.context;
    return modeNav(
      data.nav,
      deviceProfile.mode,
      tenantBase(business.type, business.slug),
      modeAvailability(data.context.role, data.capabilities),
    );
  });
  $effect(() => {
    if (!IS_SPA || data.outcome !== 'ok') return;
    if (deviceProfile.shared) {
      void syncSharedDevice();
      return;
    }
    const { id, name, slug, type } = data.context.business;
    const last = deviceProfile.personal?.lastBusiness;
    if (last?.id === id && last.slug === slug && last.type === type && last.name === name) return;
    deviceProfile.setPersonal(data.user.id, { lastBusiness: { id, name, slug, type } });
  });

  // The Android app's home-screen widgets and launcher shortcuts follow the
  // business on screen (`LunaShell.setWidgetContext`). The role only decides
  // whether the widget asks for today's money at all; the API decides what
  // it gets. A shared device's widgets never show money.
  $effect(() => {
    if (!IS_SPA || data.outcome !== 'ok' || detectRuntime() !== 'capacitor-android') return;
    const { id, name, slug, type } = data.context.business;
    const context = {
      userId: data.user.id,
      businessId: id,
      businessName: name,
      basePath: tenantBase(type, slug),
      role: data.context.role ?? '',
      shared: !!deviceProfile.shared,
    };
    void import('$lib/native/luna-shell')
      .then((shell) => shell.setWidgetContext(context))
      .catch(() => undefined);
  });

  // Product analytics (PostHog plan §1.3): the business group by id, its
  // type and plan tier, and the role here as an event property.
  useBusinessAnalytics(() =>
    data.outcome === 'ok'
      ? {
          id: data.context.business.id,
          type: data.context.business.type,
          tier: data.context.tier,
          role: data.context.role,
        }
      : null,
  );

  // Leaving business A for B drops every A query (FND-FR-09). Socket rooms
  // and in-memory stores join this release as they land.
  const queryClient = useQueryClient();
  let previousBusinessId: string | null = null;
  $effect(() => {
    const id = data.outcome === 'ok' ? data.context.business.id : null;
    if (previousBusinessId && previousBusinessId !== id) {
      void releaseBusiness(queryClient, previousBusinessId);
      // And its device read cache for this user (read-layer-brief §9.2, A5).
      void wipeBusinessLocal(data.user.id, previousBusinessId);
      // Abort the old business's assistant streams and drop its threads (AI-FR-05).
      disposeAgentStores(previousBusinessId);
      // The panel's conversation and any handed-off question stay behind.
      assistantPanel.reset();
    }
    previousBusinessId = id;
    // Account › Notifications turns this business on first (pwa-brief §6.7).
    if (id) rememberAlertsBusiness(id);
  });

  // The shell's business-room signals: menu edits and publishes refresh the
  // menu everywhere, a plan change reloads the context (FND-FR-63).
  useBusinessSignals(
    () => (data.outcome === 'ok' ? data.context.business.id : null),
    () => (data.outcome === 'ok' ? data.context.business.slug : null),
  );

  // A device cache written for another role or capability set is wiped
  // before anything could read it (read-layer-brief §9.2). Online, the app
  // builds then save the shell and who is signed in, for a cold offline
  // start (READ-08); offline nothing is written back.
  $effect(() => {
    if (data.outcome !== 'ok') return;
    const { context, capabilities, businesses } = data;
    const userId = data.user.id;
    const offline = data.offline;
    const sessionExpiresAt = data.sessionExpiresAt;
    const displayName = data.user.name;
    void reconcileBusinessLocal(userId, context.business.id, {
      role: context.role,
      capabilityHash: capabilities.version,
    }).then(() => {
      if (offline) return;
      void rememberShell(context.business.id, context, capabilities);
      void rememberOfflineSession({
        userId,
        displayName,
        sessionExpiresAt,
        businesses,
        current: context,
      });
    });
    // The logo is one of the photos this business's data references (§4.9).
    postImageRefs(userId, context.business.id, 'logo', [context.business.logo]);
  });

  // Offline writes (OFF-02c): on a shared device in the app, keep this
  // business's grant fresh while online and evaluate `canWriteOffline`
  // (grant, PIN unlock, clock) for the banner and the lock screen.
  $effect(() => {
    if (!IS_SPA || data.outcome !== 'ok') return;
    // OFF-04b: on the person's own device, MANAGER+ sell offline too.
    offlineWrite.start(data.context.business.id, !data.offline, data.context.role);
  });
  $effect(() => () => offlineWrite.stop());

  // Offline selling (OFF-04): the outbox on a shared device in the app, the
  // pricing kit beside the grant, and "make this device ready": every family
  // the offline till, KDS and tables read, saved in the background whenever
  // the business opens online (and again when the connection comes back).
  $effect(() => {
    if (!IS_SPA || data.outcome !== 'ok') return;
    const businessId = data.context.business.id;
    const capabilities = data.capabilities;
    const role = data.context.role;
    const timeZone = data.context.business.timezone;
    const online = !data.offline;
    const userId = data.user.id;
    reachability.setProbe(probeApi);
    // Untracked (perf-plan §2.1.8): `start()` reads the outbox's own state
    // before its first await, and tracking it re-ran this effect once the
    // runtime was built, asking for the pricing kit and readiness twice.
    const run = async () => {
      await offlineOutbox.start(businessId, userId, queryClient, role);
      const families = offlineFamilies(businessId, capabilities, browserStaffClient(), {
        role,
        timeZone,
        personal: !deviceProfile.shared,
        heldMenu: () => queryClient.getQueryData<PosMenuRaw>(posKeys.menu(businessId)),
      });
      const needsPricing = offlineOutbox.supported(businessId, role);
      if (online) {
        await offlineOutbox.refreshPricing(businessId).catch(() => undefined);
        await offlineReadiness.prepare(businessId, families, queryClient, { needsPricing });
      } else {
        await offlineReadiness.inspect(businessId, families, { needsPricing });
      }
    };
    untrack(() => void run());
  });
  // The pricing kit follows the grant (hourly while online, §6.4): a tax
  // change online reaches the till before it next goes offline.
  $effect(() => {
    if (!IS_SPA || data.outcome !== 'ok') return;
    if (offlineWrite.lastRefresh?.kind !== 'stored') return;
    void offlineOutbox.refreshPricing(data.context.business.id);
  });
  $effect(() => () => offlineOutbox.stop());
  // The outlet LAN hub (LAN-01): on a shared Windows till or kitchen PC,
  // follow the hub (or serve, on the hub PC). A no-op with no hub designated.
  $effect(() => {
    if (!IS_SPA || data.outcome !== 'ok') return;
    void hubLink.start(data.context.business.id);
    // LAN-02: while the hub is authority, reads come from its replica.
    hubReplica.start(data.context.business.id);
  });
  $effect(() => () => {
    hubReplica.stop();
    hubLink.stop();
  });
  let wasOnline = true;
  $effect(() => {
    if (!IS_SPA || data.outcome !== 'ok') return;
    const online = reachability.online;
    offlineOutbox.setOnline(online);
    if (online && !wasOnline) {
      const businessId = data.context.business.id;
      const families = offlineFamilies(businessId, data.capabilities, browserStaffClient(), {
        role: data.context.role,
        timeZone: data.context.business.timezone,
        personal: !deviceProfile.shared,
        heldMenu: () => queryClient.getQueryData<PosMenuRaw>(posKeys.menu(businessId)),
      });
      const needsPricing = offlineOutbox.supported(businessId, data.context.role);
      void offlineOutbox.refreshPricing(businessId, { force: true }).finally(() =>
        offlineReadiness.prepare(businessId, families, queryClient, {
          force: true,
          needsPricing,
        }),
      );
      if (data.offline) void invalidateAll();
    }
    wasOnline = online;
  });

  // Offline read-only (READ-08): when the connection is back, every load
  // runs again against the server and the shell leaves offline mode.
  $effect(() => {
    if (data.outcome !== 'ok' || !data.offline) return;
    const back = () => void invalidateAll();
    window.addEventListener('online', back);
    const timer = setInterval(() => {
      if (navigator.onLine) back();
    }, 30_000);
    return () => {
      window.removeEventListener('online', back);
      clearInterval(timer);
    };
  });

  // The installed app's /launch device cookies (pwa-brief §4.2): the server
  // set them for the page it rendered; client navigations report here.
  afterNavigate((navigation) => {
    if (IS_SPA || !navigation.to) return;
    const path = navigation.to.url.pathname;
    if (navigation.type === 'enter') seedRememberedWorkspace(path);
    else rememberWorkspaceAfterNavigation(path);
  });

  // The Android app (NAT-02): keep this device registered for alerts from
  // the business on screen; ask for permission only at the mode's useful
  // moment (never on first launch; NAT-04 `promptOnNavigation`). A lazy
  // chunk, never loaded in a browser.
  afterNavigate((navigation) => {
    if (!IS_SPA || data.outcome !== 'ok' || !navigation.to) return;
    if (detectRuntime() !== 'capacitor-android') return;
    const ctx = {
      userId: data.user.id,
      businessId: data.context.business.id,
      prompt: promptOnNavigation(deviceProfile.mode, navigation.to.url.pathname),
    };
    void import('$lib/native/push').then((push) => push.syncNativePush(ctx)).catch(() => undefined);
  });
</script>

{#if data.outcome === 'ok'}
  {#if data.approvalAlerts}
    {#key data.context.business.id}
      <ApprovalAlerts
        businessId={data.context.business.id}
        tenant={tenantBase(data.context.business.type, data.context.business.slug)}
      />
    {/key}
  {/if}
  {#if data.serviceCalls}
    {#key data.context.business.id}
      <ServiceCallAlerts
        businessId={data.context.business.id}
        userId={data.user.id}
        access={data.serviceCalls}
      />
    {/key}
  {/if}
  {#snippet shell()}
    <TenantShell
      context={data.context}
      businesses={data.businesses}
      nav={shellNav ?? data.nav}
      user={data.user}
      roleLabel={roleName(
        data.context.role,
        data.roleLabel,
        verticalOf(data.context.business.type),
      )}
      planBanner={data.planBanner}
      deletion={data.deletion}
      clock={data.clock}
      assistant={data.assistant?.allowed === true}
      assistantOff={data.assistant?.reason === 'feature_disabled' && data.assistant.canManage}
    >
      {@render children()}
    </TenantShell>
  {/snippet}
  {#if data.assistant?.allowed}
    {#key data.context.business.id}
      <AssistantRoot context={data.context} access={data.assistant}>
        {@render shell()}
      </AssistantRoot>
    {/key}
  {:else}
    {@render shell()}
  {/if}
{:else}
  <ContextOutcome
    outcome={data.outcome}
    message={data.message}
    businessName={'businessName' in data ? data.businessName : undefined}
    superAdmin={data.user.role === 'super_admin'}
  />
{/if}
