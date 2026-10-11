<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * A tenant settings section (settings-brief §3, minimal cards; a narrower label column than the account area because the section rail sits beside it): the title and one
   * line of description in a left column from `lg` up, the content beside
   * it; sections are separated by hairlines, never boxed.
   */
  interface Props {
    id: string;
    title: string;
    description?: string;
    /** Status or action beside the title, e.g. an "On" badge. */
    aside?: Snippet;
    /** Title and description above the content, full width (wide tables). */
    stacked?: boolean;
    children: Snippet;
  }

  let { id, title, description, aside, stacked = false, children }: Props = $props();
</script>

<section
  aria-labelledby="{id}-title"
  class={[
    'grid scroll-mt-6 gap-x-8 gap-y-5 border-t py-8 first:border-t-0 first:pt-0',
    !stacked && 'lg:grid-cols-[11rem_minmax(0,1fr)] 2xl:grid-cols-[13rem_minmax(0,1fr)] 2xl:gap-x-12',
  ]}
  {id}
  data-section
>
  <div class="flex flex-col gap-1.5">
    <div class="flex items-center gap-2.5">
      <h2 id="{id}-title" class="text-base font-semibold text-foreground">{title}</h2>
      {#if aside}{@render aside()}{/if}
    </div>
    {#if description}
      <p class="max-w-prose text-sm leading-6 text-pretty text-muted-foreground">{description}</p>
    {/if}
  </div>
  <div class="flex min-w-0 flex-col gap-5">
    {@render children()}
  </div>
</section>
