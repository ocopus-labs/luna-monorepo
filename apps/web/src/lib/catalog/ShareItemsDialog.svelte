<script lang="ts">
  import {
    brandCatalogKeys,
    invalidateCatalog,
    shareItems,
    sharePlanChanged,
    shareRefusal,
    toPresentedError,
    toSectionState,
    type PolicyClient,
    type ShareExclusion,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Dialog, ListSkeleton, toast } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import ShareReview from './ShareReview.svelte';
  import { toggleExclusion } from './share';

  /**
   * ML-5 "Share with all locations" (VE-1): a location's own items become
   * brand items, and every other location's same product (same SKU, barcode
   * or style code) is linked to them, keeping its stock, history and price.
   * Opens on the server's preview (nothing written); the owner can leave a
   * location's match out; the share is one server transaction that checks
   * everything again. Used from HQ › Catalogue › From locations and from a
   * location's own Products list (brand owners only).
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    franchiseId: string;
    businessId: string;
    itemIds: readonly string[];
    onDone?: () => void;
  }

  let { open = $bindable(), client, franchiseId, businessId, itemIds, onDone }: Props = $props();
  const queryClient = useQueryClient();

  let exclude = $state<ShareExclusion[]>([]);
  let busy = $state(false);
  let failure = $state<string | null>(null);

  const key = (ex: readonly ShareExclusion[]) =>
    ['franchise', franchiseId, 'catalog', 'share', businessId, [...itemIds].sort(), ex] as const;
  // Every link found (no exclusions) lists the rows; the current preview decides.
  const all = createQuery(() => ({
    queryKey: key([]),
    queryFn: () => shareItems(client, franchiseId, { businessId, itemIds }, 'preview'),
    enabled: open && itemIds.length > 0,
    gcTime: 0,
  }));
  const current = createQuery(() => ({
    queryKey: key(exclude),
    queryFn: () => shareItems(client, franchiseId, { businessId, itemIds, exclude }, 'preview'),
    enabled: open && itemIds.length > 0 && exclude.length > 0,
    gcTime: 0,
  }));
  const view = $derived(exclude.length ? current.data : all.data);
  const section = $derived(toSectionState(all));

  $effect(() => {
    if (!open) {
      exclude = [];
      failure = null;
    }
  });

  async function confirm() {
    busy = true;
    failure = null;
    try {
      // H4: apply exactly what was reviewed (409 if it moved since).
      const out = await shareItems(client, franchiseId, {
        businessId,
        itemIds,
        exclude,
        planHash: view?.planHash,
      });
      toast.success(m.catalog_share_done({ links: String(out.totalLinks) }));
      const touched = new Set(out.links.map((l) => l.businessId));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: brandCatalogKeys.all(franchiseId) }),
        ...[...touched].map((b) => invalidateCatalog(queryClient, b)),
      ]);
      open = false;
      onDone?.();
    } catch (e) {
      const blockers = shareRefusal(e);
      failure = blockers?.length
        ? blockers.map((b) => b.message).join(' ')
        : toPresentedError(e).message;
      // The plan moved (or was refused): show the fresh review.
      void all.refetch();
      if (exclude.length) void current.refetch();
      if (sharePlanChanged(e)) failure = m.catalog_share_changed();
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>{m.catalog_share_title()}</Dialog.Title>
      <Dialog.Description>{m.catalog_share_lead()}</Dialog.Description>
    </Dialog.Header>

    <div class="max-h-[60vh] overflow-y-auto">
      <SectionView
        state={section}
        noun={m.catalog_share_noun()}
        level={3}
        onRetry={() => all.refetch()}
        retrying={all.isFetching}
      >
        {#snippet loading()}<ListSkeleton rows={4} plain />{/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data()}
          {#if view && all.data}
            <ShareReview
              {view}
              rows={all.data.links}
              {exclude}
              disabled={busy}
              onToggle={(e) => (exclude = toggleExclusion(exclude, e))}
            />
          {:else}
            <ListSkeleton rows={4} plain />
          {/if}
        {/snippet}
      </SectionView>
      {#if failure}
        <Alert tone="destructive" title={m.catalog_share_failed()} class="mt-4">{failure}</Alert>
      {/if}
    </div>

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)} disabled={busy}
        >{m.common_cancel()}</Button
      >
      <Button
        loading={busy}
        disabled={!view?.ok || (exclude.length > 0 && current.isFetching)}
        onclick={confirm}
        data-testid="share-confirm">{m.catalog_share_open()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
