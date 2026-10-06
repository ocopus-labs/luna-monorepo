<script lang="ts">
  import type { Snippet } from 'svelte';

  /**
   * The heading block of an auth step. The heading takes focus when the step
   * changes (PRD 01 Â§8: "step changes move focus to the step heading"), so
   * screen-reader and keyboard users land on the new step, not on the body.
   */
  interface Props {
    title: string;
    /** Change this to move focus to the heading (e.g. the step id). */
    focusKey?: string | number | null;
    /** Focus the heading when it mounts (a new step replaced the old one). */
    focusOnMount?: boolean;
    children?: Snippet;
  }

  let { title, focusKey = null, focusOnMount = false, children }: Props = $props();
  let heading = $state<HTMLHeadingElement | null>(null);
  let first = true;

  $effect(() => {
    void focusKey;
    if (first) {
      first = false;
      if (focusOnMount) heading?.focus();
      return;
    }
    heading?.focus();
  });
</script>

<div class="flex flex-col gap-2 motion-safe:animate-step-in">
  <h1
    bind:this={heading}
    tabindex="-1"
    class="text-2xl font-semibold tracking-tight text-balance text-foreground outline-none"
  >
    {title}
  </h1>
  {#if children}
    <p class="text-sm leading-6 text-pretty text-muted-foreground">{@render children()}</p>
  {/if}
</div>
