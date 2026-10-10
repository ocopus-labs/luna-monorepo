<script lang="ts">
  import {
    customerKeys,
    fetchCustomerDuplicates,
    formatDate,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Dialog, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import type { CustomersPage } from './access';
  import MergeDialog from './MergeDialog.svelte';

  /**
   * The possible-duplicates queue (customers-brief §5.1, BE-CUS-17): pairs
   * that share an email, or a name and the last four digits of the phone.
   * Names and masked phones only. Merging is always an explicit choice: the
   * older record is offered as the one to keep.
   */
  interface Props {
    p: CustomersPage;
    client: PolicyClient;
    open: boolean;
    onOpen: (id: string) => void;
  }
  let { p, client, open = $bindable(false), onOpen }: Props = $props();

  const dupes = createQuery(() => ({
    queryKey: customerKeys.duplicates(p.businessId),
    queryFn: () => fetchCustomerDuplicates(client, p.businessId),
    enabled: open,
    staleTime: 0,
  }));

  let mergeOpen = $state(false);
  let pair = $state<{ survivor: { id: string; name: string }; duplicateId: string } | null>(null);

  function review(a: { id: string; name: string; createdAt: string }, b: typeof a) {
    // Keep the older record: it usually carries the history.
    const [older, newer] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
    pair = { survivor: { id: older.id, name: older.name }, duplicateId: newer.id };
    mergeOpen = true;
  }
  const reason = (r: string) => (r === 'same_email' ? 'Same email' : 'Same name and phone ending');
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="max-h-[min(44rem,calc(100dvh-2rem))] w-[min(36rem,calc(100%-2rem))] overflow-y-auto"
  >
    <Dialog.Header>
      <Dialog.Title>Possible duplicates</Dialog.Title>
      <Dialog.Description
        >Records that may be the same person. Nothing is merged until you confirm.</Dialog.Description
      >
    </Dialog.Header>
    {#if dupes.isPending}
      <div class="flex flex-col gap-2" aria-busy="true">
        {#each [0, 1, 2] as i (i)}<Skeleton class="h-14 w-full" />{/each}
      </div>
    {:else if dupes.isError}
      <ErrorState
        title="Couldn’t load duplicates"
        message={dupes.error.message}
        onRetry={() => dupes.refetch()}
        class="items-start text-left"
      />
    {:else if dupes.data.pairs.length === 0}
      <p class="text-sm text-muted-foreground">No likely duplicates right now.</p>
    {:else}
      <ul class="divide-y border-y" aria-label="Possible duplicates">
        {#each dupes.data.pairs as d (`${d.a.id}:${d.b.id}`)}
          <li class="flex flex-wrap items-center justify-between gap-3 py-3">
            <div class="flex min-w-0 flex-col gap-0.5">
              <p class="text-[0.9375rem] text-foreground">
                <Button variant="link" class="h-auto min-h-11 px-0" onclick={() => onOpen(d.a.id)}
                  >{d.a.name}</Button
                >
                <span class="text-muted-foreground"> and </span>
                <Button variant="link" class="h-auto min-h-11 px-0" onclick={() => onOpen(d.b.id)}
                  >{d.b.name}</Button
                >
              </p>
              <p class="text-xs text-muted-foreground tabular-nums">
                {reason(d.reason)} · {d.a.phoneMasked || '—'} · added {formatDate(d.a.createdAt, {
                  timeZone: p.timezone,
                })} and {formatDate(d.b.createdAt, { timeZone: p.timezone })}
              </p>
            </div>
            <Button variant="outline" size="sm" onclick={() => review(d.a, d.b)}
              ><Icon name="merge" size={16} />Review merge</Button
            >
          </li>
        {/each}
      </ul>
    {/if}
  </Dialog.Content>
</Dialog.Root>

{#if pair}
  <MergeDialog
    {p}
    {client}
    survivor={pair.survivor}
    duplicateId={pair.duplicateId}
    bind:open={mergeOpen}
    onMerged={(id) => {
      void dupes.refetch();
      onOpen(id);
    }}
  />
{/if}
