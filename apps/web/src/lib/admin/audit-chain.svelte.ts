import { toPresentedError, type AuditChainReport } from '@ocopus/client-core';

/**
 * One audit-chain check's state (compliance PR-6): run it on demand and
 * keep the last report or error. A page can hold it to put the button in
 * its header and the result under it (`AuditChainCheck chain={…}`).
 */
export class AuditChain {
  busy = $state(false);
  report = $state<AuditChainReport | null>(null);
  error = $state<string | null>(null);

  async check(run: () => Promise<AuditChainReport>): Promise<void> {
    this.busy = true;
    this.error = null;
    try {
      this.report = await run();
    } catch (failure) {
      this.report = null;
      this.error = toPresentedError(failure).message;
    } finally {
      this.busy = false;
    }
  }
}
