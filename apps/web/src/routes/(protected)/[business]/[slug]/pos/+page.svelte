<script lang="ts">
  import { PageHeader } from '@ocopus/ui';
  import { getFeatureLabel } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { navItemLabel, roleName } from '$lib/i18n/labels';
  import { businessVertical } from '$lib/i18n/vertical';
  import { onMount } from 'svelte';
  import { goto, replaceState } from '$app/navigation';
  import { page as appPage } from '$app/state';
  import { askForAlerts } from '$lib/device/alerts';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { useWakeLock } from '$lib/display/kiosk.svelte';
  import { posPage } from '$lib/pos/access';
  import PosRegister from '$lib/pos/PosRegister.svelte';
  import { pendingTillScanOf } from '$lib/pos/scan-to-add';
  import { useTenders } from '$lib/pos/tenders-query.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { PageProps } from './$types';

  /**
   * The till (PRD 03, `/[business]/[slug]/pos`). A caller who can't sell gets
   * one state in place, with no quote or menu request (POS-FR-01):
   * ACCOUNTANT sees the forbidden state, a business over its plan sees
   * the read-only state, and a business with POS off sees how to turn it on.
   */
  let { data }: PageProps = $props();
  const pos = $derived(posPage(data));
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const label = $derived(
    navItemLabel(
      { id: 'pos', label: business ? getFeatureLabel('pos', business.type) : 'POS' },
      businessVertical(),
    ),
  );
  const tenders = useTenders(() => ({
    businessId: pos?.businessId ?? null,
    enabled: !!pos?.access.pay,
  }));
  const tableParam = $derived(appPage.url.searchParams.get('table'));
  const addToParam = $derived(appPage.url.searchParams.get('addTo'));
  // ORD-5: "Start exchange sale" from a return opens the till with its credit.
  const creditParam = $derived(appPage.url.searchParams.get('credit'));
  // QA-F2 (POS-7): the till takes the credit over (it holds it until a sale
  // spends it); the address loses `?credit=`, so a reload or a later sale
  // never offers it again.
  // Scan to add: the product just made from an unknown code goes in the
  // cart once; the address loses `?scan=&item=` the same way.
  const scanParam = pendingTillScanOf(appPage.url.searchParams);
  onMount(() => {
    const once = ['credit', 'scan', 'item'].filter((k) => appPage.url.searchParams.has(k));
    if (!once.length) return;
    const url = new URL(appPage.url);
    for (const k of once) url.searchParams.delete(k);
    replaceState(`${url.pathname}${url.search}${url.hash}`, appPage.state);
  });

  // Captain (NAT-04): the floor sent the waiter here for one table; once the
  // order or round is in the kitchen, back to the floor. Right after the
  // first send is when alerts make sense to a waiter, so the app asks then.
  const fromFloor = $derived(appPage.url.searchParams.get('from') === 'captain');
  let askedForAlerts = false;
  function sent() {
    if (!pos) return;
    if (!askedForAlerts && deviceProfile.mode === 'captain') {
      askedForAlerts = true;
      void askForAlerts({ userId: data.user.id, businessId: pos.businessId });
    }
    // A beat on the till first, so a kitchen ticket that is printing in the
    // page finishes before the page goes.
    if (fromFloor) {
      const floor = `${pos.tenant}/captain`;
      setTimeout(() => void goto(floor, { replaceState: true }), 1000);
    }
  }

  // A Counter POS device keeps its screen on while the till is open.
  useWakeLock(() => deviceProfile.mode === 'counter' && !!pos?.access.sell);
</script>

<svelte:head>
  <title>{label}{business ? ` · ${business.name}` : ''}</title>
</svelte:head>

{#if pos && pos.access.sell}
  <h1 class="sr-only">{label}</h1>
  {#key pos.businessId}
    <PosRegister
      page={pos}
      tenders={tenders.current}
      upiQrReady={tenders.upiQrReady}
      invoiceSeries={tenders.invoiceSeries}
      stockOn={data.stock === true}
      initialTableId={tableParam}
      initialRoundOrderId={addToParam}
      initialCreditId={creditParam}
      initialScan={scanParam}
      nav={data.outcome === 'ok' && data.nav ? data.nav : { groups: [], bottom: [] }}
      user={data.user}
      roleLabel={data.outcome === 'ok'
        ? roleName(data.context?.role, data.roleLabel ?? '', data.context?.business.type)
        : ''}
      clock={data.outcome === 'ok' ? (data.clock ?? null) : null}
      onSent={sent}
      leavesAfterSend={fromFloor}
    />
  {/key}
{:else if pos && business}
  <!-- Not a work surface: the shell's normal page column (shellFocus is off). -->
  <PageHeader class="pb-8 sm:pb-10" title={label} />
  {#if pos.access.reason === 'feature_disabled' || pos.access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="lock"
      title={m.pos_page_off_title({ label })}
      body={pos.access.canEnableFeature
        ? m.pos_page_off_can_enable({ label })
        : m.pos_page_off_owner({ label })}
      href={pos.access.canEnableFeature ? `${pos.tenant}/settings` : null}
      action={m.pos_page_open_settings()}
    />
  {:else if pos.access.reason === 'grace_readonly'}
    <StateNotice
      icon="billing"
      title={m.pos_page_paused_title()}
      body={m.pos_page_paused_body()}
      href="/dashboard/billing"
      action={m.pos_page_open_billing()}
    />
  {:else if pos.access.reason === 'plan'}
    <StateNotice
      icon="lock"
      title={m.pos_page_plan_title()}
      body={m.pos_page_plan_body({ label })}
      href="/dashboard/billing"
      action={m.pos_page_see_plans()}
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.pos_page_forbidden_title()}
      body={m.pos_page_forbidden_body({ business: business.name })}
    />
  {/if}
{/if}
