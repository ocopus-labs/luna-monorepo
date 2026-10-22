<script lang="ts">
  import { StarRating, Stars, ThumbsToggle } from '../../src';

  let stars = $state(0);
  let thumbs = $state<'up' | 'down' | null>(null);
</script>

<StarRating aria-label="How was your visit?" bind:value={stars} />
<Stars rating={4} />
<ThumbsToggle aria-label="Paneer tikka" bind:value={thumbs} />
<p data-testid="values">{stars}|{thumbs ?? 'none'}</p>
