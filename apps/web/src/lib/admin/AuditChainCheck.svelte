<script lang="ts">
  import {
    AUDIT_CHAIN_BREAKS,
    formatDateTime,
    toPresentedError,
    type AuditChainReport,
  } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';

  /**
   * Compliance PR-6: verify an audit log's hash chain on demand. Every
   * entry is sealed into a chain a minute or so after it's written; the
   * check re-computes the chain and names the first entry that doesn't fit
   * (changed, missing, or out of order). Each run is itself audited.
   */
  interface Props {
    /** What is being checked, for the copy ("this business’s audit log"). */
    subject: string;
    run: () => Promise<AuditChainReport>;
  }

  let { subject, run }: Props = $props();

  let busy = $state(false);
  let report = $state<AuditChainReport | null>(null);
  let error = $state<string | null>(null);
  const fmt = new Intl.NumberFormat('en-IN');

  async function check() {
    busy = true;
    error = null;
    try {
      report = await run();
    } catch (failure) {
      report = null;
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-2 border-y py-3 sm:flex-row sm:items-center sm:justify-between">
  <div class="flex min-w-0 flex-col gap-0.5 text-sm" aria-live="polite">
    {#if report?.ok}
      <span class="flex items-center gap-1.5 font-medium text-success-soft-foreground">
        <Icon name="permission" size={16} /> Intact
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
    {:else if error}
      <span class="text-destructive">Couldn’t run the check: {error}</span>
    {:else}
      <span class="font-medium">Integrity</span>
      <span class="text-muted-foreground"
        >Re-compute the hash chain over {subject} and find any entry changed or removed.</span
      >
    {/if}
  </div>
  <Button variant="outline" size="sm" loading={busy} onclick={check} class="shrink-0">
    <Icon name="permission" size={16} />
    {report ? 'Check again' : 'Verify integrity'}
  </Button>
</div>
