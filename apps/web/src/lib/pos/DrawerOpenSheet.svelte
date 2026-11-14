<script lang="ts">
  import { financeKeys } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import OpenDrawerDialog from '$lib/finance/OpenDrawerDialog.svelte';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * CQ-3 (QA RE-5): open the cash drawer without leaving the till or the
   * payment screen: count the float, open, and the caller carries on (the
   * payment retries under the same attempt key). Someone else opening it
   * first counts as open too. STAFF may open a drawer (blind count: the
   * response they get carries no figures). Every drawer read is refreshed.
   */
  interface Props {
    open: boolean;
    businessId: string;
    currency: string;
    /** A drawer is open now (this sheet opened it, or someone else did). */
    onReady: () => void;
  }
  let { open = $bindable(false), businessId, currency, onReady }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();

  function ready() {
    void queryClient.invalidateQueries({ queryKey: financeKeys.drawer(businessId) });
    onReady();
  }
</script>

<OpenDrawerDialog
  bind:open
  {businessId}
  {currency}
  {client}
  onOpened={ready}
  onAlreadyOpen={ready}
/>
