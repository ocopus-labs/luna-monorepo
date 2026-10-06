<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * A settings-style form section (design brief §9, minimal cards): title and
   * a line of description in a left column from `xl` up, the fields beside
   * it; sections are separated by a hairline, never boxed.
   */
  interface Props {
    id: string;
    title: string;
    description?: string;
    /** Right-aligned status next to the title, e.g. "Saved". */
    aside?: Snippet;
    children: Snippet;
  }

  let { id, title, description, aside, children }: Props = $props();
</script>

<section
  aria-labelledby={id}
  class="grid gap-x-10 gap-y-5 border-t py-8 first:border-t-0 first:pt-0 last:pb-0 xl:grid-cols-[13rem_minmax(0,1fr)]"
>
  <div class="flex flex-col gap-1">
    <div class="flex items-center justify-between gap-3">
      <h2 {id} class="text-base font-semibold text-foreground">{title}</h2>
      {#if aside}<span class="xl:hidden">{@render aside()}</span>{/if}
    </div>
    {#if description}<p class="text-sm leading-6 text-pretty text-muted-foreground">
        {description}
      </p>{/if}
    {#if aside}<span class="hidden pt-1 xl:block">{@render aside()}</span>{/if}
  </div>
  <div class="flex min-w-0 flex-col gap-5">
    {@render children()}
  </div>
</section>
