<script lang="ts">
  import { daysRemainingLabel, formatDate, type PrivacyRequestList } from '@ocopus/client-core';
  import {
    DSR_KIND_LABELS,
    DSR_STATUS_LABELS,
    DSR_SUBJECT_KIND_LABELS,
    type DsrKind,
    type DsrStatus,
    type DsrSubjectKind,
  } from '@ocopus/domain/browser';
  import { Button, StatusBadge, Table } from '@ocopus/ui';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import type { AdminList } from '$lib/admin/list/list-state.svelte';
  import { CLOCK_LABELS, clockTone, requestStatusTone } from './request-view';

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

  const kindLabel = (k: string) => DSR_KIND_LABELS[k as DsrKind] ?? k;
  const who = (k: string) => DSR_SUBJECT_KIND_LABELS[k as DsrSubjectKind] ?? k;
</script>

<Table.Root
  label="Privacy requests, page {data.page} of {Math.max(1, data.totalPages)}"
  rowNavigation
  class={fetching ? 'opacity-70 transition-opacity' : ''}
>
  <Table.Header>
    <tr class="border-b">
      <Table.Head>Request</Table.Head>
      {#if showBusiness}<Table.Head>Business</Table.Head>{/if}
      <SortHead {list} key="receivedAt" label="Received" />
      <SortHead {list} key="dueAt" label="Days left" first="asc" />
      <Table.Head>Status</Table.Head>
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
              <span class="font-mono">{r.reference}</span> · {who(r.subjectKind)}
            </span>
          </div>
        </Table.Cell>
        {#if showBusiness}
          <Table.Cell class="text-sm">{r.businessName ?? 'Luna'}</Table.Cell>
        {/if}
        <Table.Cell class="text-sm text-muted-foreground tabular-nums"
          >{r.receivedAt ? formatDate(r.receivedAt) : 'Not verified'}</Table.Cell
        >
        <Table.Cell>
          {#if r.clock.state === 'not_started' || r.clock.state === 'closed'}
            <span class="text-sm text-muted-foreground">{CLOCK_LABELS[r.clock.state]}</span>
          {:else}
            <StatusBadge
              tone={clockTone(r.clock.state)}
              label={daysRemainingLabel(r.clock.daysRemaining)}
            />
          {/if}
        </Table.Cell>
        <Table.Cell>
          <StatusBadge
            tone={requestStatusTone(r.status)}
            label={DSR_STATUS_LABELS[r.status as DsrStatus] ?? r.status}
          />
        </Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table.Root>
