<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Icon, PageHeader } from '@ocopus/ui';

  /** An editor page's title block: a way back to the list, then the title. */
  interface Props {
    title: string;
    backHref: string;
    backLabel: string;
    lead?: string;
    actions?: Snippet;
  }

  let { title, backHref, backLabel, lead, actions }: Props = $props();
</script>

<a
  href={backHref}
  class="-ml-1 inline-flex h-9 items-center gap-1.5 self-start rounded-lg px-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
>
  <Icon name="arrow-left" />
  {backLabel}
</a>
<PageHeader {title} description={lead} {actions} class="pt-2 pb-8 sm:pb-10" />
