<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    formatDayKey,
    shiftTimesLong,
    type BulkShiftResult,
    type ShiftInput,
  } from '@ocopus/client-core';
  import { Icon, Sheet, Button } from '@ocopus/ui';
  import { teamErrorMessage } from './errors';
  import { conflictLabel } from './schedule';
  import { ApiError } from '@ocopus/client-core';

  /**
   * What a bulk write did (team-brief §7.4, BE-TEAM-22): the shifts created,
   * then each refused row with its reason and clashes, by row.
   */
  interface Props {
    open: boolean;
    title: string;
    result: BulkShiftResult | null;
    sent: readonly ShiftInput[];
    nameOf: (memberId: string) => string;
    /** Rows skipped before sending (members no longer active). */
    skipped?: number;
  }

  let { open = $bindable(false), title, result, sent, nameOf, skipped = 0 }: Props = $props();

  const reason = (e: BulkShiftResult['errors'][number]) =>
    teamErrorMessage(new ApiError({ status: 400, code: e.code, message: e.message }));
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(26.25rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    <Sheet.Header class="border-b px-6 pt-6 pb-4">
      <Sheet.Title>{title}</Sheet.Title>
      {#if result}
        <Sheet.Description class="tabular-nums">
          {[
            m.team_bulk_added({ count: result.created.length }),
            result.errors.length ? m.team_bulk_not_added_count({ count: result.errors.length }) : null,
            skipped ? m.team_bulk_skipped({ count: skipped }) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Sheet.Description>
      {/if}
    </Sheet.Header>
    {#if result}
      <div class="min-h-0 flex-1 overflow-y-auto">
        {#if result.errors.length > 0}
          <section class="px-6 pt-5" aria-labelledby="bulk-failed">
            <h3
              id="bulk-failed"
              class="flex items-center gap-2 text-[0.8125rem] font-semibold text-foreground"
            >
              <Icon name="warning" size={16} class="text-warning-soft-foreground" />{m.team_bulk_not_added()}
            </h3>
            <ul class="mt-2 divide-y border-y text-[0.8125rem]">
              {#each result.errors as e (e.index)}
                {@const row = sent[e.index]}
                <li class="flex flex-col gap-0.5 py-2.5">
                  {#if row}
                    <span class="flex items-baseline justify-between gap-3">
                      <span class="font-medium text-foreground">{nameOf(row.businessUserId)}</span>
                      <span class="text-muted-foreground tabular-nums"
                        >{formatDayKey(row.date)} · {shiftTimesLong(
                          row.startTime,
                          row.endTime,
                        )}</span
                      >
                    </span>
                  {/if}
                  <span class="text-muted-foreground">
                    {#if e.conflicts?.length}{m.team_bulk_clashes({
                        list: e.conflicts.map(conflictLabel).join(', '),
                      })}{:else}{reason(e)}{/if}
                  </span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
        <section class="px-6 py-5" aria-labelledby="bulk-created">
          <h3
            id="bulk-created"
            class="flex items-center gap-2 text-[0.8125rem] font-semibold text-foreground"
          >
            <Icon name="check-circle" size={16} class="text-success-soft-foreground" />{m.team_bulk_added_title()}
          </h3>
          {#if result.created.length === 0}
            <p class="mt-2 text-[0.8125rem] text-muted-foreground">{m.team_bulk_nothing()}</p>
          {:else}
            <ul class="mt-2 divide-y border-y text-[0.8125rem]">
              {#each result.created as s (s.id)}
                <li class="flex items-baseline justify-between gap-3 py-2">
                  <span class="text-foreground">{nameOf(s.businessUserId)}</span>
                  <span class="text-muted-foreground tabular-nums"
                    >{formatDayKey(s.date)} · {shiftTimesLong(s.startTime, s.endTime)}</span
                  >
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      </div>
    {/if}
    <div class="flex border-t px-6 py-4">
      <Button class="ml-auto" onclick={() => (open = false)}>{m.common_done()}</Button>
    </div>
  </Sheet.Content>
</Sheet.Root>
