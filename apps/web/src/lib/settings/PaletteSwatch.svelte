<script lang="ts">
  /**
   * A small preview of one palette, painted by its own tokens
   * (`data-palette`, which follows light/dark): the accent panel, and a page
   * with a primary button (fill + its label colour) and a line of muted text.
   */
  interface Props {
    palette: string;
  }

  let { palette }: Props = $props();
</script>

<span
  data-palette={palette}
  class="flex h-10 w-[4.5rem] shrink-0 overflow-hidden rounded-md border bg-canvas"
  aria-hidden="true"
>
  <span class="flex w-5/12 items-end bg-accent-panel p-1.5">
    <span class="h-1 w-full rounded-full bg-accent-panel-foreground/60"></span>
  </span>
  <span class="flex flex-1 flex-col justify-center gap-1.5 bg-background px-1.5">
    <span class="flex h-3 items-center rounded-[3px] bg-primary px-1">
      <span class="h-0.5 w-3/5 rounded-full bg-primary-foreground"></span>
    </span>
    <span class="h-1 w-3/4 rounded-full bg-muted-foreground/40"></span>
  </span>
</span>
