<script lang="ts">
  import {
    E_MANDATE_COPY,
    YEARLY_BILLING_ENABLED,
    needsMandateApproval,
  } from '@ocopus/domain/browser';
  import { Alert } from '@ocopus/ui';

  /**
   * BE-PA-40: a renewal above the RBI e-mandate limit (₹15,000) needs the
   * cardholder's approval every time. Prepared for yearly plans (pa22) and
   * rendered nowhere until `YEARLY_BILLING_ENABLED` ships with yearly Dodo
   * products (D10): with the flag off this component draws nothing.
   */
  interface Props {
    /** What the card will be charged at renewal, incl. GST, in paise. */
    renewalChargePaise: number;
  }

  let { renewalChargePaise }: Props = $props();
  const show = $derived(YEARLY_BILLING_ENABLED && needsMandateApproval(renewalChargePaise));
</script>

{#if show}
  <Alert tone="info" title={E_MANDATE_COPY.title} role="none">{E_MANDATE_COPY.body}</Alert>
{/if}
