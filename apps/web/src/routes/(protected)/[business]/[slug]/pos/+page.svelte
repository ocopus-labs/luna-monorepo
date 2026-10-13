<script lang="ts">
  import { getFeatureLabel } from '@ocopus/domain/browser';
  import { goto } from '$app/navigation';
  import { page as appPage } from '$app/state';
  import { askForAlerts } from '$lib/device/alerts';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { useWakeLock } from '$lib/display/kiosk.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { posPage } from '$lib/pos/access';
  import PosRegister from '$lib/pos/PosRegister.svelte';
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
  const label = $derived(business ? getFeatureLabel('pos', business.type) : 'POS');
  const tableParam = $derived(appPage.url.searchParams.get('table'));
  const addToParam = $derived(appPage.url.searchParams.get('addTo'));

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
      tenders={data.tenders}
      stockOn={data.stock === true}
      initialTableId={tableParam}
      initialRoundOrderId={addToParam}
      nav={data.outcome === 'ok' && data.nav ? data.nav : { groups: [], bottom: [] }}
      user={data.user}
      roleLabel={data.outcome === 'ok' ? (data.roleLabel ?? '') : ''}
      clock={data.outcome === 'ok' ? (data.clock ?? null) : null}
      onSent={sent}
      leavesAfterSend={fromFloor}
    />
  {/key}
{:else if pos && business}
  <!-- Not a work surface: the shell's normal page column (shellFocus is off). -->
  <PageHeader title={label} />
  {#if pos.access.reason === 'feature_disabled' || pos.access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="lock"
      title="{label} is turned off"
      body={pos.access.canEnableFeature
        ? `Turn on ${label} in Settings to take orders and payments here.`
        : `An owner can turn on ${label} in Settings.`}
      href={pos.access.canEnableFeature ? `${pos.tenant}/settings` : null}
      action="Open Settings"
    />
  {:else if pos.access.reason === 'grace_readonly'}
    <StateNotice
      icon="billing"
      title="The till is paused"
      body="This business is over its plan, so new orders and payments are off until billing is sorted. Past orders are still on the Orders page."
      href="/dashboard/billing"
      action="Open billing"
    />
  {:else if pos.access.reason === 'plan'}
    <StateNotice
      icon="lock"
      title="Not on your plan"
      body="Your plan doesn't include {label}."
      href="/dashboard/billing"
      action="See plans"
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title="You can't use the till"
      body="Your role in {business.name} can see reports and orders, but not take orders or payments. Ask an owner if you need it."
    />
  {/if}
{/if}
