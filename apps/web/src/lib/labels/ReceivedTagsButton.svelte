<script lang="ts">
  import {
    catalogKeys,
    fetchCatalogItem,
    ApiError,
    priceTagRowsForLines,
    toPresentedError,
    type CatalogItem,
    type PriceTagSourceLine,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { browserStaffClient } from '$lib/session/staff';
  import PrintTagsDialog from './PrintTagsDialog.svelte';

  /**
   * RX-14: "Print labels for received qty" on a document that brought stock
   * in: a goods receipt (RX-04) now, a transfer receipt (RX-10) when its
   * screen lands. Each line's catalog item is read when the dialog opens, and
   * each SKU gets as many tags as pieces arrived undamaged.
   */
  interface Props {
    businessId: string;
    timezone?: string;
    lines: readonly PriceTagSourceLine[];
    /** "GRN-0012" */
    subject: string;
  }

  let { businessId, timezone, lines, subject }: Props = $props();
  const client = browserStaffClient();
  let open = $state(false);

  const itemIds = $derived([
    ...new Set(lines.map((l) => l.catalogItemId).filter((id): id is string => !!id)),
  ]);

  const items = createQuery(() => ({
    queryKey: [...catalogKeys.all(businessId), 'tag-items', ...itemIds] as const,
    queryFn: async (): Promise<CatalogItem[]> => {
      // A handful of products per receipt; one read each, four at a time.
      const out: CatalogItem[] = [];
      for (let i = 0; i < itemIds.length; i += 4) {
        const batch = await Promise.all(
          itemIds.slice(i, i + 4).map((id) =>
            // A product deleted since the receipt is just not tagged; any
            // other failure fails the read and is shown.
            fetchCatalogItem(client, businessId, id).catch((e: unknown) =>
              e instanceof ApiError && e.status === 404 ? null : Promise.reject(e),
            ),
          ),
        );
        for (const item of batch) if (item) out.push(item);
      }
      return out;
    },
    enabled: open && itemIds.length > 0,
  }));

  const resolved = $derived(priceTagRowsForLines(lines, items.data ?? []));
</script>

{#if itemIds.length > 0}
  <Button
    variant="outline"
    size="touch"
    onclick={() => (open = true)}
    loading={open && items.isPending}
  >
    <Icon name="printer" size={16} />{m.catalog_tags_received_open()}
  </Button>
  {#if open && items.isError}
    <Alert tone="destructive">{toPresentedError(items.error).message}</Alert>
  {/if}
  {#if items.data}
    <PrintTagsDialog
      {open}
      {businessId}
      {timezone}
      rows={resolved.rows}
      unmatched={resolved.unmatched}
      {subject}
      onOpenChange={(o) => (open = o)}
    />
  {/if}
{/if}
