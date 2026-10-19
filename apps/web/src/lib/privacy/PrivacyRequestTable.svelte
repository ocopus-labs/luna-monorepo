<script lang="ts">
  import { formatDate, type PrivacyRequestList } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, StatusBadge, Table } from '@ocopus/ui';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import type { AdminList } from '$lib/admin/list/list-state.svelte';
  import { clockTone, requestStatusTone } from './request-view';
  import {
    clockLabel,
    daysRemainingLabel,
    kindLabel,
    statusLabel,
    subjectKindLabel,
  } from './labels';

  /**
   * The rows of a privacy-request queue (compliance PR-4): reference and
   * what is asked, who, when it came in, the days left (the column that
   * matters) and status. Luna's admin also sees the business.
   */
  interface Props {
    data: PrivacyRequestList;
    list: AdminList;
    showBusiness?: boolean;
    fetching?: boolean;
    hrefOf: (id: string) => string;
    onOpen: (id: string) => void;
  }

  let { data, list, showBusiness = false, fetching = false, hrefOf, onOpen }: Props = $props();
</script>

<Table.Root
  label={m.privacy_table_label({ page: data.page, pages: Math.max(1, data.totalPages) })}
  rowNavigation
  class={fetching ? 'opacity-70 transition-opacity' : ''}
>
  <Table.Header>
    <tr class="border-b">
      <Table.Head>{m.privacy_head_request()}</Table.Head>
      {#if showBusiness}<Table.Head>{m.privacy_head_business()}</Table.Head>{/if}
      <SortHead {list} key="receivedAt" label={m.privacy_head_received()} />
      <SortHead {list} key="dueAt" label={m.privacy_head_days_left()} first="asc" />
      <Table.Head>{m.privacy_head_status()}</Table.Head>
    </tr>
  </Table.Header>
  <Table.Body>
    {#each data.data as r (r.id)}
      <Table.Row interactive class="cursor-pointer" onclick={() => onOpen(r.id)}>
        <Table.Cell class="h-14 py-2">
          <div class="flex min-w-0 flex-col items-start">
            <Button
              variant="link"
              size="sm"
              class="px-0 font-medium text-foreground"
              data-row-primary
              href={hrefOf(r.id)}
              onclick={(e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                onOpen(r.id);
              }}>{kindLabel(r.kind)}</Button
            >
            <span class="text-xs text-muted-foreground">
              <span class="font-mono">{r.reference}</span> · {subjectKindLabel(r.subjectKind)}
            </span>
          </div>
        </Table.Cell>
        {#if showBusiness}
          <Table.Cell class="text-sm">{r.businessName ?? 'Luna'}</Table.Cell>
        {/if}
        <Table.Cell class="text-sm text-muted-foreground tabular-nums"
          >{r.receivedAt ? formatDate(r.receivedAt) : m.privacy_not_verified()}</Table.Cell
        >
        <Table.Cell>
          {#if r.clock.state === 'not_started' || r.clock.state === 'closed'}
            <span class="text-sm text-muted-foreground">{clockLabel(r.clock.state)}</span>
          {:else}
            <StatusBadge
              tone={clockTone(r.clock.state)}
              label={daysRemainingLabel(r.clock.daysRemaining)}
            />
          {/if}
        </Table.Cell>
        <Table.Cell>
          <StatusBadge tone={requestStatusTone(r.status)} label={statusLabel(r.status)} />
        </Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table.Root>
