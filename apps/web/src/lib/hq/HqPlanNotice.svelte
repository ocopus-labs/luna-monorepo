<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button } from '@ocopus/ui';

  /**
   * The RX-36 write gate, as a calm notice (franchise-plan §3.2): HQ changes
   * need an outlet of the brand on Enterprise. Owners get the way to plans.
   */
  interface Props {
    owner: boolean;
    class?: string;
  }
  let { owner, class: className }: Props = $props();
</script>

<Alert tone="info" title={m.hq_plan_notice_title()} class={className}>
  {m.hq_plan_notice_body()}
  {#snippet actions()}
    {#if owner}
      <Button size="sm" variant="outline" href="/dashboard/billing"
        >{m.hq_coverage_see_plans()}</Button
      >
    {/if}
  {/snippet}
</Alert>
