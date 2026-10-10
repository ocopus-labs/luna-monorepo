<script lang="ts">
  import { Button, Icon } from '@ocopus/ui';

  /** Previous / next for a paged admin table, with the true total. */
  interface Props {
    page: number;
    totalPages: number;
    total: number;
    noun: [string, string];
    onPage: (page: number) => void;
  }

  let { page, totalPages, total, noun, onPage }: Props = $props();
  const fmt = new Intl.NumberFormat('en-IN');
</script>

<nav class="flex flex-wrap items-center justify-between gap-3 border-t pt-4" aria-label="Pages">
  <p class="text-sm text-muted-foreground tabular-nums">
    {fmt.format(total)}
    {total === 1 ? noun[0] : noun[1]} · page {page} of {Math.max(1, totalPages)}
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
