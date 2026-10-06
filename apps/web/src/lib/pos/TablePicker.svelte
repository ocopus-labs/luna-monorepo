<script lang="ts">
  import { toPresentedError, type PosTable } from '@ocopus/client-core';
  import { Button, ErrorState, Sheet, Skeleton, cn } from '@ocopus/ui';

  /**
   * The dine-in table picker (PRD 03 POS-FR-28): every table, grouped by
   * section, refetched each time it opens so a table seated on another till
   * isn't offered. Only `available` tables can be chosen; the others show
   * their status in words.
   */
  interface Props {
    open: boolean;
    tables: readonly PosTable[] | undefined;
    loading: boolean;
    error: unknown;
    selectedId: string | null;
    onRetry: () => void;
    onPick: (table: PosTable) => void;
    onOpenChange: (open: boolean) => void;
  }

  let { open, tables, loading, error, selectedId, onRetry, onPick, onOpenChange }: Props = $props();

  const STATUS: Record<string, string> = {
    occupied: 'Occupied',
    reserved: 'Reserved',
    cleaning: 'Being cleaned',
    maintenance: 'Out of service',
  };
  const sections = $derived.by(() => {
    const keys = [...new Set((tables ?? []).map((t) => t.section ?? ''))];
    return keys.map(
      (key) => [key, (tables ?? []).filter((t) => (t.section ?? '') === key)] as const,
    );
  });
  const freeCount = $derived((tables ?? []).filter((t) => t.status === 'available').length);
</script>

<Sheet.Root {open} {onOpenChange}>
  <Sheet.Content side="right" class="w-[min(26rem,100%-2rem)]">
    <Sheet.Header class="pr-12">
      <Sheet.Title>Choose a table</Sheet.Title>
      <Sheet.Description>
        {#if tables}{freeCount} of {tables.length} free right now.{:else}Checking which tables are
          free.{/if}
      </Sheet.Description>
    </Sheet.Header>

    {#if error}
      <ErrorState
        level={3}
        title="Couldn't load the tables"
        message={toPresentedError(error).message}
        {onRetry}
        class="items-start text-left"
      />
    {:else if loading && !tables}
      <div class="grid grid-cols-3 gap-2" aria-busy="true">
        <span class="sr-only">Loading tables…</span>
        {#each Array.from({ length: 9 }, (_, i) => i) as i (i)}<Skeleton
            class="h-16 rounded-xl"
          />{/each}
      </div>
    {:else if tables && tables.length === 0}
      <p class="text-sm text-muted-foreground">
        No tables are set up yet. An owner or manager can add them under Tables.
      </p>
    {:else}
      {#each sections as [section, list] (section)}
        <div class="flex flex-col gap-2">
          {#if sections.length > 1}
            <h3 class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {section || 'Other'}
            </h3>
          {/if}
          <div class="grid grid-cols-3 gap-2" role="list">
            {#each list as t (t.id)}
              {@const free = t.status === 'available'}
              <div role="listitem">
                <Button
                  variant="outline"
                  class={cn(
                    'h-16 w-full flex-col gap-0.5 px-2',
                    t.id === selectedId && 'border-primary bg-accent text-accent-foreground',
                  )}
                  disabled={!free}
                  aria-pressed={t.id === selectedId}
                  aria-label="{t.name}, {free
                    ? `${t.capacity} seats`
                    : (STATUS[t.status] ?? t.status)}"
                  onclick={() => onPick(t)}
                >
                  <span class="text-base font-semibold">{t.name}</span>
                  <span class="text-xs font-normal text-muted-foreground">
                    {free ? `${t.capacity} seats` : (STATUS[t.status] ?? t.status)}
                  </span>
                </Button>
              </div>
            {/each}
          </div>
        </div>
      {/each}
    {/if}
  </Sheet.Content>
</Sheet.Root>
