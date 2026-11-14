<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { currentPricingHref } from '$lib/shell/help-links';

  /**
   * "Comparing plans? See plans and pricing" under the sign-in and register
   * forms (CQ-10, QA A-3): the marketing pricing page, in a new tab so the
   * form keeps what was typed. Store builds show no purchase UI, so nothing.
   */
  const href = currentPricingHref();
</script>

{#if href}
  <p class="-mt-3 text-sm text-muted-foreground" data-testid="pricing-link">
    {m.auth_pricing_prompt()}
    <a
      {href}
      target="_blank"
      rel="noopener noreferrer"
      class="font-medium text-primary underline-offset-4 hover:underline"
      >{m.auth_see_pricing()}<span class="sr-only"> {m.ui_sidebar_new_tab()}</span></a
    >
  </p>
{/if}
