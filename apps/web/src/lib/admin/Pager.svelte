<script lang="ts">
  import { Button, Icon } from '@ocopus/ui';

  /**
   * Previous / next for a server-paged admin table. The result count lives
   * in the list toolbar; this says where you are.
   */
  interface Props {
    page: number;
    totalPages: number;
    onPage: (page: number) => void;
  }

  let { page, totalPages, onPage }: Props = $props();
  const fmt = new Intl.NumberFormat('en-IN');
</script>

{#if totalPages > 1 || page > 1}
  <nav class="flex flex-wrap items-center justify-between gap-3 border-t pt-4" aria-label="Pages">
    <p class="text-sm text-muted-foreground tabular-nums">
      Page {fmt.format(page)} of {fmt.format(Math.max(1, totalPages))}
    </p>
    <div class="flex gap-2">
      <Button variant="outline" disabled={page <= 1} onclick={() => onPage(page - 1)}
        ><Icon name="chevron-left" size={16} /> Previous</Button
      >
      <Button variant="outline" disabled={page >= totalPages} onclick={() => onPage(page + 1)}
        >Next <Icon name="chevron-right" size={16} /></Button
      >
    </div>
  </nav>
{/if}
