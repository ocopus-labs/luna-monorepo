<script lang="ts">
  import {
    customerKeys,
    fetchCustomerDuplicates,
    formatDate,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Dialog, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { CustomersPage } from './access';
  import MergeDialog from './MergeDialog.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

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
  const reason = (r: string) =>
    r === 'same_email' ? m.cust_dupes_reason_email() : m.cust_dupes_reason_name_phone();
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="max-h-[min(44rem,calc(100dvh-2rem))] w-[min(36rem,calc(100%-2rem))] overflow-y-auto"
  >
    <Dialog.Header>
      <Dialog.Title>{m.cust_dupes_title()}</Dialog.Title>
      <Dialog.Description>{m.cust_dupes_desc()}</Dialog.Description>
    </Dialog.Header>
    {#if dupes.isPending}
      <div class="flex flex-col gap-2" aria-busy="true">
        {#each [0, 1, 2] as i (i)}<Skeleton class="h-14 w-full" />{/each}
      </div>
    {:else if dupes.isError}
      <ErrorState
        title={m.cust_dupes_load_failed()}
        message={dupes.error.message}
        onRetry={() => dupes.refetch()}
        class="items-start text-left"
      />
    {:else if dupes.data.pairs.length === 0}
      <p class="text-sm text-muted-foreground">{m.cust_dupes_none()}</p>
    {:else}
      <ul class="divide-y border-y" aria-label={m.cust_dupes_title()}>
        {#each dupes.data.pairs as d (`${d.a.id}:${d.b.id}`)}
          <li class="flex flex-wrap items-center justify-between gap-3 py-3">
            <div class="flex min-w-0 flex-col gap-0.5">
              <p class="text-[0.9375rem] text-foreground">
                <RichText text={m.cust_dupes_pair({ a: slot('a'), b: slot('b') })}
                  >{#snippet part(name)}{@const who = name === 'a' ? d.a : d.b}<Button
                      variant="link"
                      class="h-auto min-h-11 px-0"
                      onclick={() => onOpen(who.id)}>{who.name}</Button
                    >{/snippet}</RichText
                >
              </p>
              <p class="text-xs text-muted-foreground tabular-nums">
                {m.cust_dupes_meta({
                  reason: reason(d.reason),
                  phone: d.a.phoneMasked || '—',
                  dateA: formatDate(d.a.createdAt, { timeZone: p.timezone }),
                  dateB: formatDate(d.b.createdAt, { timeZone: p.timezone }),
                })}
              </p>
            </div>
            <Button variant="outline" size="sm" onclick={() => review(d.a, d.b)}
              ><Icon name="merge" size={16} />{m.cust_dupes_review_merge()}</Button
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
