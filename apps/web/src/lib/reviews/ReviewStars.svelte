<script lang="ts">
  import { ratingToThumbs } from '@ocopus/domain/browser';
  import { Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * A rating as the guest gave it: stars ("4 out of 5"), or a thumb for a
   * dish rated from the post-order sheet (stored 5/1, `kind: 'thumbs'`).
   */
  interface Props {
    rating: number;
    kind?: string;
  }

  let { rating, kind = 'stars' }: Props = $props();
  const up = $derived(ratingToThumbs(rating) === 'up');
</script>

{#if kind === 'thumbs'}
  <span class="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
    <Icon
      name={up ? 'thumb-up' : 'thumb-down'}
      variant="duotone"
      size={16}
      class={up ? 'text-success' : 'text-muted-foreground'}
    />
    {up ? m.reviews_liked() : m.reviews_not_liked()}
  </span>
{:else}
  <span class="inline-flex items-center gap-1 font-semibold text-foreground tabular-nums">
    <Icon name="reviews" variant="duotone" size={16} class="text-warning" />
    {rating}<span class="sr-only"> {m.reviews_out_of_five()}</span>
  </span>
{/if}
