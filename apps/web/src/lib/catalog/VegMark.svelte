<script lang="ts">
  import { cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The Indian food-type symbol (FSSAI): a square outline with a filled dot
   * for vegetarian, a filled triangle for non-vegetarian. Drawn in the status
   * tokens, so it follows light/dark, and labelled, so colour is never the
   * only signal. Nothing renders for an unmarked item.
   */
  interface Props {
    /** `true` veg, `false` non-veg, `null` not marked. */
    veg: boolean | null;
    class?: string;
  }

  let { veg, class: className }: Props = $props();
</script>

{#if veg !== null}
  <svg
    viewBox="0 0 16 16"
    role="img"
    aria-label={veg ? m.catalog_food_veg() : m.catalog_food_non_veg()}
    class={cn('size-3.5 shrink-0', veg ? 'text-success' : 'text-destructive', className)}
  >
    <rect
      x="1"
      y="1"
      width="14"
      height="14"
      rx="2"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
    />
    {#if veg}
      <circle cx="8" cy="8" r="3.5" fill="currentColor" />
    {:else}
      <path d="M8 4.25 12 11.25H4Z" fill="currentColor" />
    {/if}
  </svg>
{/if}
