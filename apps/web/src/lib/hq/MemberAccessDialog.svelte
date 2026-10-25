<script lang="ts">
  import {
    setHqMemberOutlets,
    updateHqMember,
    type BrandOutlet,
    type HqMember,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Dialog, toast } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import HqPlanNotice from './HqPlanNotice.svelte';
  import RoleOutletFields from './RoleOutletFields.svelte';
  import { hqWriteFailure, type HqWriteFailure } from './admin';

  /**
   * Change an HQ member's role and an area manager's outlets (owners). The
   * role goes first: the outlet scope only exists on an area manager.
   */
  interface Props {
    open: boolean;
    brandId: string;
    member: HqMember | null;
    owner: boolean;
    founder: boolean;
    outlets: readonly BrandOutlet[];
    onSaved: () => void | Promise<void>;
  }
  let {
    open = $bindable(false),
    brandId,
    member,
    owner,
    founder,
    outlets,
    onSaved,
  }: Props = $props();
  const client = browserStaffClient();

  let role = $state('viewer');
  let businessIds = $state<string[]>([]);
  let busy = $state(false);
  let failure = $state<HqWriteFailure | null>(null);
  const ready = $derived(role !== 'area_manager' || businessIds.length > 0);

  $effect(() => {
    if (open && member) {
      role = member.role;
      businessIds = member.outlets.map((o) => o.businessId);
      failure = null;
    }
  });

  async function save() {
    if (!member) return;
    busy = true;
    failure = null;
    let roleChanged = false;
    try {
      if (role !== member.role) {
        await updateHqMember(client, brandId, member.userId, { role });
        roleChanged = true;
      }
      if (role === 'area_manager') {
        await setHqMemberOutlets(client, brandId, member.userId, businessIds);
      }
      toast.success(m.hq_team_saved({ name: member.name }));
      open = false;
      await onSaved();
    } catch (e) {
      failure = hqWriteFailure(e);
      // The role went through but the outlets didn't: show the list as it is.
      if (roleChanged) await onSaved();
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{m.hq_team_edit_title({ name: member?.name ?? '' })}</Dialog.Title>
      <Dialog.Description>{m.hq_team_edit_lead()}</Dialog.Description>
    </Dialog.Header>
    <form
      class="flex flex-col gap-5"
      onsubmit={(e) => {
        e.preventDefault();
        if (ready) void save();
      }}
    >
      <RoleOutletFields bind:role bind:businessIds {outlets} {founder} />
      {#if failure}
        {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
            >{failure.message}</Alert
          >{/if}
      {/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
        <Button type="submit" loading={busy} disabled={!ready}>{m.common_save()}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
