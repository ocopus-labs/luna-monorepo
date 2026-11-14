<script lang="ts">
  import {
    addOwnedOutlet,
    fetchBusinesses,
    hqAdminKeys,
    ownedOutletCandidates,
    toSectionState,
    type BusinessSummary,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import type { Vertical } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Dialog, ListSkeleton, toast } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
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
    /** CQ-25: the brand's words (menu/guests for food, catalog/customers for retail). */
    vertical?: Vertical;
    brandId: string;
    userId: string;
    onAdded: () => void | Promise<void>;
  }
  let { open = $bindable(false), brandId, userId, vertical = 'default', onAdded }: Props = $props();
  const client = browserStaffClient();

  const candidates = createQuery(() => ({
    queryKey: hqAdminKeys.candidates(brandId),
    queryFn: async () => ownedOutletCandidates(await fetchBusinesses(client), userId),
    enabled: open,
    gcTime: 0,
  }));
  const section = $derived(toSectionState(candidates, { isEmpty: (d) => d.length === 0 }));

  let adding = $state<string | null>(null);
  let failure = $state<HqWriteFailure | null>(null);

  $effect(() => {
    if (open) failure = null;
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
      <Dialog.Description>{m.hq_wizard_outlets_lead({ vertical })}</Dialog.Description>
    </Dialog.Header>

    {#if failure}
      <Alert
        tone={failure.plan ? 'info' : 'destructive'}
        title={failure.plan ? m.hq_plan_notice_title() : undefined}>{failure.message}</Alert
      >
    {/if}

    <SectionView
      state={section}
      noun={m.hq_noun_outlets()}
      level={3}
      onRetry={() => candidates.refetch()}
      retrying={candidates.isFetching}
    >
      {#snippet loading()}<ListSkeleton rows={2} />{/snippet}
      {#snippet empty()}
        <p class="text-sm text-muted-foreground">{m.hq_wizard_no_candidates()}</p>
      {/snippet}
      {#snippet data(list)}
        <ul class="flex flex-col divide-y border-y" data-testid="hq-add-candidates">
          {#each list as b (b.id)}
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
      {/snippet}
    </SectionView>

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_close()}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
