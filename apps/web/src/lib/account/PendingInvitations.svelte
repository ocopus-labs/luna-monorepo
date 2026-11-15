<script lang="ts">
  import {
    acceptMyInvitation,
    fetchMyInvitations,
    queryKeys,
    toPresentedError,
    type MyInvitation,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';

  /**
   * CQ-22 (V-25): invitations waiting for this account's email, on the
   * account home. An invitee who verified their email and left used to come
   * back to "Create your first business" with no trace of the invite; now
   * they can join from here. A failed read hides the section: the invite
   * link in the email still works.
   */
  const client = browserStaffClient();
  const invites = createQuery(() => ({
    queryKey: queryKeys.account.invitations(),
    queryFn: () => fetchMyInvitations(client),
    staleTime: 30_000,
  }));

  let joining = $state<string | null>(null);
  let error = $state<string | null>(null);

  async function join(invite: MyInvitation) {
    joining = invite.id;
    error = null;
    try {
      const res = await acceptMyInvitation(client, invite.id);
      await goto(`${tenantBase(res.business.type, res.business.slug)}/dashboard`, {
        invalidateAll: true,
      });
    } catch (failure) {
      error = toPresentedError(failure).message;
      await invites.refetch();
    } finally {
      joining = null;
    }
  }
</script>

{#if invites.data && invites.data.length > 0}
  <section
    aria-labelledby="pending-invitations"
    class="flex flex-col gap-3"
    data-pending-invitations
  >
    <h2 id="pending-invitations" class="text-base font-semibold text-foreground">
      {m.account_invites_title()}
    </h2>
    {#if error}<Alert tone="destructive">{error}</Alert>{/if}
    <ul class="flex flex-col divide-y divide-border/70 border-y border-border/70">
      {#each invites.data as invite (invite.id)}
        <li class="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p class="min-w-0 text-sm text-foreground">
            <span class="block font-medium">
              {m.account_invites_row({ business: invite.business.name, role: invite.roleLabel })}
            </span>
            {#if invite.inviterName}
              <span class="block text-muted-foreground">
                {m.account_invites_from({ name: invite.inviterName })}
              </span>
            {/if}
          </p>
          <Button
            class="shrink-0"
            loading={joining === invite.id}
            disabled={joining !== null}
            onclick={() => join(invite)}
          >
            {m.account_invite_join_title({ business: invite.business.name })}
          </Button>
        </li>
      {/each}
    </ul>
  </section>
{/if}
