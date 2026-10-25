<script lang="ts">
  import {
    addOwnedOutlet,
    fetchBusinesses,
    ownedOutletCandidates,
    type BusinessSummary,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Dialog, Skeleton, toast } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import HqPlanNotice from './HqPlanNotice.svelte';
  import { hqWriteFailure, type HqWriteFailure } from './admin';

  /**
   * "Add a business you own" (franchise-plan §2.2 step 2): one of the
   * caller's own businesses, live and in no brand, joins as a company
   * outlet. The server checks ownership and eligibility again
   * (`OUTLET_IN_FRANCHISE`, `OUTLET_NOT_ELIGIBLE`); this list only keeps the
   * choice honest.
   */
  interface Props {
    open: boolean;
    brandId: string;
    userId: string;
    owner: boolean;
    onAdded: () => void | Promise<void>;
  }
  let { open = $bindable(false), brandId, userId, owner, onAdded }: Props = $props();
  const client = browserStaffClient();

  let candidates = $state<BusinessSummary[] | null>(null);
  let loadFailed = $state(false);
  let adding = $state<string | null>(null);
  let failure = $state<HqWriteFailure | null>(null);

  $effect(() => {
    if (!open) return;
    candidates = null;
    loadFailed = false;
    failure = null;
    fetchBusinesses(client)
      .then((list) => (candidates = ownedOutletCandidates(list, userId)))
      .catch(() => (loadFailed = true));
  });

  async function add(b: BusinessSummary) {
    adding = b.id;
    failure = null;
    try {
      await addOwnedOutlet(client, brandId, b.id);
      toast.success(m.hq_outlets_added({ name: b.name }));
      open = false;
      await onAdded();
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      adding = null;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{m.hq_wizard_add_own_title()}</Dialog.Title>
      <Dialog.Description>{m.hq_wizard_outlets_lead()}</Dialog.Description>
    </Dialog.Header>

    {#if failure}
      {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
          >{failure.message}</Alert
        >{/if}
    {/if}

    {#if loadFailed}
      <p class="text-sm text-muted-foreground">{m.hq_wizard_candidates_failed()}</p>
    {:else if candidates === null}
      <ul class="flex flex-col divide-y border-y" aria-hidden="true">
        {#each [0, 1] as i (i)}
          <li class="flex min-h-14 items-center gap-3 py-2">
            <Skeleton class="size-8 rounded-full" />
            <Skeleton class="h-4 w-40" />
          </li>
        {/each}
      </ul>
    {:else if candidates.length === 0}
      <p class="text-sm text-muted-foreground">{m.hq_wizard_no_candidates()}</p>
    {:else}
      <ul class="flex flex-col divide-y border-y" data-testid="hq-add-candidates">
        {#each candidates as b (b.id)}
          <li class="flex min-h-14 items-center gap-3 py-2">
            <BusinessMark name={b.name} logo={b.logo} size="sm" />
            <span class="min-w-0 flex-1 truncate text-sm">{b.name}</span>
            <Button
              size="sm"
              variant="outline"
              loading={adding === b.id}
              disabled={adding !== null && adding !== b.id}
              onclick={() => add(b)}
              aria-label={m.hq_wizard_add_named({ name: b.name })}>{m.hq_wizard_add()}</Button
            >
          </li>
        {/each}
      </ul>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_close()}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
