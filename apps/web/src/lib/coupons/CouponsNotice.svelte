<script lang="ts">
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { CouponsAccess, CouponsPage } from './access';

  /**
   * Why the coupons pages are closed: the `coupons` feature is off (owners
   * get the way to turn it on) or the role isn't MANAGER+ (STAFF apply codes
   * at the till instead).
   */
  interface Props {
    page: CouponsPage;
    access: CouponsAccess;
  }
  let { page: p, access }: Props = $props();
  const off = $derived(access.reason === 'feature_disabled');
</script>

<StateNotice
  icon={off ? 'lock' : 'forbidden'}
  title={off ? 'Coupons are turned off' : 'Coupons are managed by managers'}
  body={off
    ? access.canEnableFeature
      ? 'Turn on Coupons in Settings → Features to create codes for the till, QR and online orders.'
      : 'An owner can turn on Coupons in Settings → Features.'
    : `Your role in ${p.businessName} applies coupons at the till but doesn’t create them. Ask a manager for a new code.`}
  href={off && access.canEnableFeature ? `${p.tenant}/settings/features` : null}
  action="Open Features"
/>
