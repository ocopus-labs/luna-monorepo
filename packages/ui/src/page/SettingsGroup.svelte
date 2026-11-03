<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  /**
   * One group of a settings form (archetypes.md §2 Settings):
   * what the group is for on the left, its settings on the right as hairline
   * rows. No card. Groups are separated by a rule and the page gap; each
   * group has one subject (what a sale does to stock, what happens when
   * something runs out), not one per database column.
   *
   * At 1280 px with the sidebar and the settings nav the content is about
   * 720 px wide: the description column stacks above the rows under 46 rem.
   */
  interface Props {
    title: string;
    description?: string;
    id?: string;
    /** Under the rows: a consequence or a link, attached to the group. */
    footnote?: Snippet;
    /** A status beside the title (an "On" badge, a count), never an action. */
    aside?: Snippet;
    children: Snippet;
    class?: string;
  }

  let { title, description, id, footnote, aside, children, class: className }: Props = $props();
  const uid = $props.id();
  const headingId = $derived(`${id ?? uid}-title`);
</script>

<section
  {id}
  aria-labelledby={headingId}
  data-slot="settings-group"
  class={cn('@container border-t pt-8 first:border-t-0 first:pt-0', className)}
>
  <div class="grid gap-x-10 gap-y-4 @[46rem]:grid-cols-[13rem_minmax(0,1fr)]">
    <div class="flex flex-col gap-1.5">
      {#if aside}
        <div class="flex flex-wrap items-center gap-2.5">
          <h2 id={headingId} class="text-[0.9375rem] leading-6 font-semibold text-foreground">
            {title}
          </h2>
          {@render aside()}
        </div>
      {:else}
        <h2 id={headingId} class="text-[0.9375rem] leading-6 font-semibold text-foreground">
          {title}
        </h2>
      {/if}
      {#if description}
        <p class="text-[0.8125rem] leading-5 text-pretty text-muted-foreground">{description}</p>
      {/if}
    </div>
    <div class="flex min-w-0 flex-col">
      <div class="flex flex-col divide-y">{@render children()}</div>
      {#if footnote}
        <div class="pt-3 text-xs leading-[1.125rem] text-pretty text-muted-foreground">
          {@render footnote()}
        </div>
      {/if}
    </div>
  </div>
</section>
