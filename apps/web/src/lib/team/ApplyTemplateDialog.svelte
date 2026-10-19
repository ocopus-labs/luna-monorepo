<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    applyTemplatePayload,
    bulkCreateShifts,
    type BulkShiftResult,
    type ShiftInput,
    type ShiftTemplate,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { BULK_SHIFT_MAX } from '@ocopus/domain/browser';
  import { Alert, Avatar, Button, Checkbox, Dialog, Field, Select, cn } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { teamErrorMessage } from './errors';
  import { dayHeader, refreshSchedule, toneBar } from './schedule';
  import type { TeamWorkspace } from './workspace';

  /**
   * Apply template (team-brief §7.4): a template × people × weekdays of this
   * week, with the count shown before sending ("12 shifts"). One bulk request
   * of at most 200; the result sheet lists what was created and what clashed.
   */
  interface Props {
    open: boolean;
    w: TeamWorkspace;
    templates: readonly ShiftTemplate[];
    members: readonly { id: string; name: string; image: string | null; roleLabel: string }[];
    days: readonly string[];
    onresult: (result: BulkShiftResult, sent: readonly ShiftInput[]) => void;
  }

  let { open = $bindable(false), w, templates, members, days, onresult }: Props = $props();
  const queryClient = useQueryClient();

  let templateId = $state('');
  let picked = $state<string[]>([]);
  let weekdays = $state<string[]>([]);
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (!open) return;
    templateId = templates[0]?.id ?? '';
    picked = [];
    weekdays = days.slice(0, 5);
    error = null;
  });

  const template = $derived(templates.find((t) => t.id === templateId) ?? null);
  const rows = $derived(template ? applyTemplatePayload(template, picked, weekdays) : []);
  const tooMany = $derived(rows.length > BULK_SHIFT_MAX);

  const toggle = (list: string[], v: string) =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

  async function send() {
    if (busy || rows.length === 0 || tooMany) return;
    busy = true;
    error = null;
    try {
      const result = await bulkCreateShifts(w.client, w.page.businessId, rows);
      open = false;
      onresult(result, rows);
      await refreshSchedule(queryClient, w.page.businessId);
    } catch (failure) {
      error = teamErrorMessage(failure);
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="flex max-h-[min(46rem,calc(100dvh-2rem))] w-[min(35rem,calc(100%-2rem))] flex-col gap-0 p-0"
  >
    <Dialog.Header class="px-6 pt-6 pb-4">
      <Dialog.Title>{m.team_apply_title()}</Dialog.Title>
      <Dialog.Description
        >{m.team_apply_desc()}</Dialog.Description
      >
    </Dialog.Header>
    <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto border-t px-6 py-5">
      <Field.Root>
        <Field.Label>{m.team_apply_template()}</Field.Label>
        <Select
          value={templateId}
          options={templates.map((t) => ({
            value: t.id,
            label: `${t.name} · ${t.startTime}–${t.endTime}`,
          }))}
          onValueChange={(v) => (templateId = v)}
        />
      </Field.Root>

      <fieldset class="flex flex-col gap-2">
        <legend class="mb-1 text-sm font-medium text-foreground">{m.team_apply_days()}</legend>
        <div class="grid grid-cols-7 gap-1.5">
          {#each days as d (d)}
            {@const h = dayHeader(d)}
            {@const on = weekdays.includes(d)}
            <Button
              type="button"
              variant={on ? 'primary' : 'outline'}
              size="sm"
              aria-pressed={on}
              aria-label="{h.weekday} {h.day} {h.month}"
              class="h-12 flex-col gap-0 px-0 leading-tight after:hidden"
              onclick={() => (weekdays = toggle(weekdays, d))}
            >
              <span class="text-[0.6875rem] font-medium opacity-80">{h.weekday}</span>
              <span class="text-[0.875rem] font-semibold tabular-nums">{h.day}</span>
            </Button>
          {/each}
        </div>
      </fieldset>

      <fieldset class="flex flex-col">
        <legend class="mb-2 flex w-full items-center text-sm font-medium text-foreground">
          {m.team_apply_people()}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="-mr-3 ml-auto text-primary"
            onclick={() =>
              (picked = picked.length === members.length ? [] : members.map((x) => x.id))}
          >
            {picked.length === members.length ? m.common_clear() : m.team_apply_select_all()}
          </Button>
        </legend>
        <ul class="divide-y border-y">
          {#each members as member (member.id)}
            <li>
              <Field.Root orientation="horizontal" class="flex min-h-12 items-center gap-3 py-1.5">
                <Checkbox
                  checked={picked.includes(member.id)}
                  onCheckedChange={() => (picked = toggle(picked, member.id))}
                />
                <Field.Label
                  class="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 font-normal"
                >
                  <Avatar name={member.name} src={cloudImage(member.image, 'avatar')} size="sm" />
                  <span class="truncate text-[0.875rem] text-foreground">{member.name}</span>
                  <span class="ml-auto text-[0.75rem] text-muted-foreground">{member.roleLabel}</span>
                </Field.Label>
              </Field.Root>
            </li>
          {/each}
        </ul>
      </fieldset>
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}
    </div>
    <Dialog.Footer class="flex-row items-center gap-3 border-t px-6 py-4">
      <p
        class={cn(
          'mr-auto flex items-center gap-2 text-[0.8125rem] tabular-nums',
          tooMany ? 'text-destructive' : 'text-muted-foreground',
        )}
        role="status"
      >
        {#if template}<span
            class={cn('h-4 w-0.75 rounded-full', toneBar(template.color))}
            aria-hidden="true"
          ></span>{/if}
        {#if tooMany}
          {m.team_apply_too_many({ count: rows.length, max: BULK_SHIFT_MAX })}
        {:else}
          <span class="font-medium text-foreground">{rows.length}</span>
          {m.team_shift_noun({ count: rows.length })}
        {/if}
      </p>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
      <Button loading={busy} disabled={rows.length === 0 || tooMany} onclick={send}
        >{rows.length
          ? m.team_apply_add({ count: rows.length })
          : m.team_apply_add_none()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
