<script lang="ts">
  import { AUDIT_CHAIN_BREAKS, formatDateTime, type AuditChainReport } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';
  import { AuditChain } from './audit-chain.svelte';

  /**
   * Compliance PR-6: verify an audit log's hash chain on demand. Every
   * entry is sealed into a chain a minute or so after it's written; the
   * check re-computes the chain and names the first entry that doesn't fit
   * (changed, missing, or out of order). Each run is itself audited.
   *
   * UI-4g: a flat row (no box). A page that puts "Verify integrity" in its
   * header passes its own `chain` and `button={false}`; the row then shows
   * only the result, and nothing until there is one.
   */
  interface Props {
    /** What is being checked, for the copy ("this business’s audit log"). */
    subject: string;
    run: () => Promise<AuditChainReport>;
    chain?: AuditChain;
    /** Draw the Verify button here (off when the page header holds it). */
    button?: boolean;
  }

  let { subject, run, chain = new AuditChain(), button = true }: Props = $props();
  const fmt = new Intl.NumberFormat('en-IN');
  const report = $derived(chain.report);
  const shown = $derived(button || !!chain.report || !!chain.error);
</script>

{#if shown}
  <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
    <div class="flex min-w-0 flex-col gap-0.5 text-sm" aria-live="polite">
      {#if report?.ok}
        <span class="flex items-center gap-1.5 font-medium text-success">
          <Icon name="permission" size={16} /> The audit log is intact
        </span>
        <span class="text-muted-foreground">
          {fmt.format(report.checked)}
          {report.checked === 1 ? 'entry' : 'entries'} checked{report.unsealed
            ? `, ${fmt.format(report.unsealed)} still being sealed`
            : ''} · {formatDateTime(report.verifiedAt)}
        </span>
      {:else if report}
        <span class="flex items-center gap-1.5 font-medium text-destructive">
          <Icon name="security" size={16} /> Integrity check failed
        </span>
        <span class="text-muted-foreground">
          Entry <span class="font-mono break-all text-foreground">{report.firstBrokenId}</span>:
          {AUDIT_CHAIN_BREAKS[report.reason ?? ''] ?? report.reason}. {fmt.format(report.checked)}
          entries before it are intact. Treat this as a security incident.
        </span>
      {:else if chain.error}
        <span class="text-destructive">Couldn’t run the check: {chain.error}</span>
      {:else}
        <span class="font-medium">Integrity</span>
        <span class="text-muted-foreground"
          >Re-compute the hash chain over {subject} and find any entry changed or removed.</span
        >
      {/if}
    </div>
    {#if button}
      <Button
        variant="outline"
        loading={chain.busy}
        onclick={() => chain.check(run)}
        class="shrink-0"
      >
        <Icon name="permission" size={16} />
        {report ? 'Check again' : 'Verify integrity'}
      </Button>
    {/if}
  </div>
{/if}
