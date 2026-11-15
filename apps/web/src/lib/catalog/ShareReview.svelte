<script lang="ts">
  import { formatMoney, type ShareExclusion, type ShareView } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Badge, Checkbox, Section } from '@ocopus/ui';
  import {
    copyPriceLines,
    isExcluded,
    linkNotes,
    matchedByText,
    priceText,
    skippedText,
    summaryText,
    taxText,
  } from './share';

  /**
   * ML-5: the review of a share or a match, from the server's preview: the
   * brand items it creates, every location item it links (with what happens
   * to the price, GST, sizes), the locations it leaves alone, and anything
   * that refuses it. `rows` lists every link found (the preview without the
   * exclusions), `view` is the current preview (its blockers decide);
   * location links other than the source carry a "Link" box when
   * `onToggle` is given.
   */
  interface Props {
    view: ShareView;
    rows?: ShareView['links'];
    exclude?: readonly ShareExclusion[];
    onToggle?: (e: ShareExclusion) => void;
    disabled?: boolean;
  }

  let { view, rows, exclude = [], onToggle, disabled = false }: Props = $props();
  const links = $derived(rows ?? view.links);
  const skipped = $derived(view.outlets.filter((o) => o.status === 'skipped'));
  // M2: where nothing matched, the brand items go on sale as new items.
  const newAt = $derived(view.outlets.filter((o) => o.status === 'new_item'));
  const currency = $derived(view.brandCatalog.currency || 'INR');
</script>

<div class="flex flex-col gap-6" data-testid="share-review">
  {#if view.blockers.length}
    <Alert tone="destructive" title={m.catalog_share_blocked()}>
      <ul class="flex list-disc flex-col gap-1 pl-4">
        {#each view.blockers as b, i (i)}
          <li>{b.message}</li>
        {/each}
      </ul>
    </Alert>
  {/if}

  {#if view.items.length}
    <Section title={m.catalog_share_new_items()} count={view.items.length} level={3}>
      {#if !view.brandCatalog.exists}
        <p class="text-sm text-muted-foreground">
          {m.catalog_share_starts_catalogue({ currency })}
        </p>
      {/if}
      <ul class="flex flex-col divide-y border-y">
        {#each view.items as item (item.sourceItemId)}
          <li class="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <span class="font-medium text-foreground">{item.name}</span>
            <span class="text-muted-foreground"
              >{item.newCategory
                ? m.catalog_share_new_category({ name: item.categoryName })
                : item.categoryName}</span
            >
            {#if item.variants > 0}
              <Badge tone="outline">{m.catalog_share_sizes({ count: String(item.variants) })}</Badge
              >
            {/if}
            {#if item.styleCode}<span class="font-mono text-xs text-muted-foreground"
                >{item.styleCode}</span
              >{/if}
          </li>
        {/each}
      </ul>
    </Section>
  {/if}

  <Section
    title={m.catalog_share_links()}
    count={view.totalLinks}
    description={view.totalLinks ? summaryText(view) : undefined}
    level={3}
  >
    {#if links.length === 0}
      <p class="text-sm text-muted-foreground">{m.catalog_share_links_empty()}</p>
    {:else}
      <ul class="flex flex-col divide-y border-y">
        {#each links as l (`${l.businessId}:${l.localItemId}`)}
          {@const ref = { businessId: l.businessId, itemId: l.localItemId }}
          {@const notes = linkNotes(l, currency)}
          <li class="flex min-h-14 items-start gap-3 py-3 text-sm">
            {#if onToggle && l.matchedBy !== 'source'}
              <span class="flex pt-0.5">
                <Checkbox
                  checked={!isExcluded(exclude, ref)}
                  onCheckedChange={() => onToggle(ref)}
                  {disabled}
                  aria-label={m.catalog_share_link_label({
                    name: l.localName,
                    outlet: l.outletName,
                  })}
                />
              </span>
            {/if}
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="flex flex-wrap items-center gap-2">
                <span class="font-medium text-foreground">{l.outletName}</span>
                <span class="text-muted-foreground">·</span>
                <span class="text-foreground">{l.localName}</span>
                <Badge tone="outline">{matchedByText(l.matchedBy)}</Badge>
              </span>
              <span class={l.priceRefused ? 'text-warning-ink' : 'text-muted-foreground'}
                >{priceText(l, currency)}</span
              >
              {#each notes as note, i (i)}
                <span class="text-muted-foreground">{note}</span>
              {/each}
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </Section>

  {#if newAt.length && view.items.length}
    <Section title={m.catalog_share_new_at()} count={newAt.length} level={3}>
      <p class="text-sm text-muted-foreground">
        {newAt.map((o) => o.name).join(', ')}
      </p>
      <ul class="flex flex-col gap-1 text-sm text-muted-foreground">
        {#each view.items as item (item.sourceItemId)}
          <li>
            {item.available
              ? m.catalog_share_new_at_item({
                  name: item.name,
                  price: formatMoney(item.price, currency),
                  tax: taxText(
                    `${item.taxCode ?? ''}|${item.taxCategory ?? ''}|${item.taxRate ?? ''}`,
                  ),
                  mrp: item.mrp ? formatMoney(item.mrp, currency) : m.catalog_share_no_mrp(),
                })
              : m.catalog_share_new_at_hidden({ name: item.name })}
            {#each copyPriceLines(item, currency) as line, i (i)}
              <span class="block text-xs">{line}</span>
            {/each}
          </li>
        {/each}
      </ul>
    </Section>
  {/if}

  {#if skipped.length}
    <Section title={m.catalog_share_skipped()} count={skipped.length} level={3}>
      <ul class="flex flex-col gap-1 text-sm text-muted-foreground">
        {#each skipped as o (o.businessId)}
          <li>{skippedText(o)}</li>
        {/each}
      </ul>
    </Section>
  {/if}
</div>
