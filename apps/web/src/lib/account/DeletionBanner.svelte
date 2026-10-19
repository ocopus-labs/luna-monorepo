<script lang="ts">
  import { accountDate } from '$lib/account/time.svelte';
  import { cancelAccountDeletion, toPresentedError } from '@ocopus/client-core';
  import { Button, Icon, toast } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { invalidate } from '$app/navigation';
  import { browserStaffClient } from '$lib/session/staff';
  import { rememberDeletion, type PendingDeletion } from './deletion.svelte';

  /**
   * The persistent pending-deletion banner (PRD 01 AUTH-FR-27), in every
   * staff shell until the deletion is cancelled. It is a labelled region, not
   * a live alert: it is there on every page, so it shouldn't interrupt.
   */
  let { deletion }: { deletion: PendingDeletion } = $props();
  let cancelling = $state(false);

  async function cancel() {
    cancelling = true;
    try {
      await cancelAccountDeletion(browserStaffClient());
      rememberDeletion(null);
      toast.success(m.account_deletion_cancelled(), {
        description: m.account_deletion_cancelled_body(),
      });
      await invalidate('app:session');
    } catch (error) {
      toast.error(m.account_deletion_cancel_failed(), {
        description: toPresentedError(error).message,
      });
    } finally {
      cancelling = false;
    }
  }
</script>

<section
  aria-label={m.account_deletion_banner_label()}
  class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-warning/40 bg-warning-soft px-4 py-2.5 text-sm text-warning-soft-foreground sm:px-8 lg:px-12"
>
  <Icon name="warning" size={16} class="shrink-0" />
  <p class="min-w-0 flex-1">
    <span class="font-medium"
      >{m.account_deletion_banner_scheduled({ date: accountDate(deletion.scheduledFor) })}</span
    >
    {m.account_deletion_banner_signin()}
  </p>
  <Button size="sm" variant="outline" loading={cancelling} onclick={cancel}
    >{m.account_deletion_banner_cancel()}</Button
  >
</section>
