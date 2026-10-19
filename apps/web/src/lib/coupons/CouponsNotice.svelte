<script lang="ts">
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { m } from '@ocopus/i18n/messages';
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
  title={off ? m.coupons_notice_off_title() : m.coupons_notice_role_title()}
  body={off
    ? access.canEnableFeature
      ? m.coupons_notice_off_owner()
      : m.coupons_notice_off_ask()
    : m.coupons_notice_role_body({ business: p.businessName })}
  href={off && access.canEnableFeature ? `${p.tenant}/settings/features` : null}
  action={m.coupons_open_features()}
/>
