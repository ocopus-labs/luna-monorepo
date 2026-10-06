<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Button, Icon, type IconName } from '@ocopus/ui';

  /**
   * A left-aligned state message on the page surface (forbidden, feature off,
   * plan required, a teaching empty state): icon tile, a short heading, one
   * sentence, at most one action. Not a box, not centred (design brief §5a).
   */
  interface Props {
    title: string;
    body: string;
    icon: IconName;
    level?: 2 | 3;
    href?: string | null;
    action?: string;
    /** A custom action area instead of the single link. */
    actions?: Snippet;
  }

  let { title, body, icon, level = 2, href = null, action, actions }: Props = $props();
</script>

<div class="flex max-w-xl flex-col items-start gap-4 py-6" data-state-notice>
  <span class="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
    <Icon name={icon} variant="duotone" size={24} />
  </span>
  <div class="flex flex-col gap-1.5">
    <svelte:element this={`h${level}`} class="text-lg font-semibold tracking-tight text-foreground">
      {title}
    </svelte:element>
    <p class="text-sm leading-6 text-pretty text-muted-foreground">{body}</p>
  </div>
  {#if actions}
    <div class="flex flex-wrap gap-2">{@render actions()}</div>
  {:else if href && action}
    <Button {href} variant="outline">{action}</Button>
  {/if}
</div>
