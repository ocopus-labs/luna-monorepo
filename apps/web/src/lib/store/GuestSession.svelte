<script lang="ts">
  import { onMount } from 'svelte';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import AccountNoticeSheet from './AccountNoticeSheet.svelte';
  import SignInSheet from './SignInSheet.svelte';
  import { customer, loadCustomer } from './customer.svelte';

  /**
   * The guest's session on Luna's own pages (CX3: the hub and the account):
   * reads the customer session once, and hosts the sign-in sheet (Google,
   * back to this page) and the notice + 18+ sheet. No business here, so the
   * sheet names the app.
   */
  onMount(() => {
    if (!customer.resolved) void loadCustomer();
  });
</script>

<SignInSheet
  bind:open={customer.signInOpen}
  reason={customer.signInReason}
  businessName={publicEnv().PUBLIC_APP_NAME}
  googleAvailable={true}
  fallbackPath={storePath('/hub')}
/>
<AccountNoticeSheet />
