<script lang="ts">
  import {
    createShiftTemplate,
    deleteShiftTemplate,
    isOvernight,
    shiftLength,
    updateShiftTemplate,
    type ShiftTemplate,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    SHIFT_BREAK_MAX,
    SHIFT_TEMPLATE_TONES,
    type ShiftTemplateTone,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    ConfirmDialog,
    Dialog,
    EmptyState,
    Field,
    Icon,
    IconButton,
    Input,
    OptionGroup,
    Skeleton,
    TimeInput,
    toast,
    cn,
  } from '@ocopus/ui';
  import { teamErrorMessage } from './errors';
  import { hoursLabel, refreshSchedule, toneBar, TONE_NAMES } from './schedule';
  import type { TeamWorkspace } from './workspace';

  /**
   * Shift templates (team-brief §7.3, MANAGER+): the list (name, times, break,
   * colour) and one inline editor for a new or existing template. Colour is
   * one of six categorical swatches with dark pairs (D14). Deleting keeps the
   * shifts that used it, unlinked.
   */
  interface Props {
    open: boolean;
    w: TeamWorkspace;
    templates: readonly ShiftTemplate[];
    loading: boolean;
    error: string | null;
    onretry: () => void;
  }

  let { open = $bindable(false), w, templates, loading, error, onretry }: Props = $props();
  const queryClient = useQueryClient();
  const readOnly = $derived(!w.page.access.schedule.manageTemplates);

  let editing = $state<ShiftTemplate | 'new' | null>(null);
  let name = $state('');
  let start = $state('09:00');
  let end = $state('17:00');
  let breakMins = $state('0');
  let color = $state<ShiftTemplateTone>('chart-1');
  let busy = $state(false);
  let formError = $state<string | null>(null);
  let touched = $state(false);
  let deleting = $state<ShiftTemplate | null>(null);
  let deleteOpen = $state(false);
  let deleteBusy = $state(false);
  let formEl = $state<HTMLFormElement | null>(null);

  $effect(() => {
    if (!open) editing = null;
  });

  function edit(t: ShiftTemplate | 'new') {
    editing = t;
    formError = null;
    touched = false;
    if (t === 'new') {
      name = '';
      start = '09:00';
      end = '17:00';
      breakMins = '0';
      const used = new Set(templates.map((x) => x.color));
      color = SHIFT_TEMPLATE_TONES.find((c) => !used.has(c)) ?? 'chart-1';
    } else {
      name = t.name;
      start = t.startTime;
      end = t.endTime;
      breakMins = String(t.breakMinutes ?? 0);
      color = (SHIFT_TEMPLATE_TONES as readonly string[]).includes(t.color ?? '')
        ? (t.color as ShiftTemplateTone)
        : 'chart-1';
    }
    // The editor sits under the list: bring it into view.
    queueMicrotask(() => formEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  const length = $derived(shiftLength(start, end));
  const breakN = $derived(Number.parseInt(breakMins || '0', 10));
  const errors = $derived({
    name: !name.trim()
      ? 'Give the template a name.'
      : name.trim().length > 100
        ? 'At most 100 characters.'
        : null,
    times:
      start === end
        ? 'A shift needs a start and an end.'
        : length === null
          ? 'Give a start and an end time.'
          : null,
    break:
      !Number.isFinite(breakN) || breakN < 0 || breakN > SHIFT_BREAK_MAX
        ? `0 to ${SHIFT_BREAK_MAX} minutes.`
        : length !== null && breakN >= length
          ? 'Shorter than the shift.'
          : null,
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy || !editing || errors.name || errors.times || errors.break) return;
    busy = true;
    formError = null;
    const body = { name: name.trim(), startTime: start, endTime: end, breakMinutes: breakN, color };
    try {
      if (editing === 'new') {
        await createShiftTemplate(w.client, w.page.businessId, body);
        toast.success(`Template “${body.name}” added`);
      } else {
        await updateShiftTemplate(w.client, w.page.businessId, editing.id, body);
        toast.success(`Template “${body.name}” saved`, {
          description: 'Shifts already on the rota keep their times.',
        });
      }
      editing = null;
      await refreshSchedule(queryClient, w.page.businessId);
    } catch (failure) {
      formError = teamErrorMessage(failure);
    } finally {
      busy = false;
    }
  }

  async function doDelete() {
    if (!deleting || deleteBusy) return;
    deleteBusy = true;
    try {
      const { unlinkedShifts } = await deleteShiftTemplate(
        w.client,
        w.page.businessId,
        deleting.id,
      );
      toast.success(`Template “${deleting.name}” deleted`, {
        description: unlinkedShifts
          ? `${unlinkedShifts} ${unlinkedShifts === 1 ? 'shift keeps' : 'shifts keep'} their times.`
          : undefined,
      });
      if (editing !== 'new' && editing?.id === deleting.id) editing = null;
      deleteOpen = false;
      await refreshSchedule(queryClient, w.page.businessId);
    } catch (failure) {
      deleteOpen = false;
      toast.error('Couldn’t delete the template', { description: teamErrorMessage(failure) });
    } finally {
      deleteBusy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="flex max-h-[min(44rem,calc(100dvh-2rem))] w-[min(35rem,calc(100%-2rem))] flex-col gap-0 p-0"
  >
    <Dialog.Header class="px-6 pt-6 pb-4">
      <Dialog.Title>Shift templates</Dialog.Title>
      <Dialog.Description
        >Reusable times for the rota. Pick one when adding a shift, or apply it to several people at
        once.</Dialog.Description
      >
    </Dialog.Header>

    <div class="min-h-0 flex-1 overflow-y-auto border-t">
      {#if loading}
        <div class="divide-y" aria-busy="true">
          {#each [0, 1, 2] as i (i)}<div class="flex items-center gap-3 px-6 py-3.5">
              <Skeleton class="h-8 w-0.75" /><Skeleton class="h-4 w-32" /><Skeleton
                class="ml-auto h-4 w-24"
              />
            </div>{/each}
        </div>
      {:else if error}
        <div class="px-6 py-5">
          <Alert tone="destructive" title="Couldn’t load the templates">
            {#snippet actions()}<Button variant="outline" size="sm" onclick={onretry}>Retry</Button
              >{/snippet}
          </Alert>
        </div>
      {:else if templates.length === 0 && editing !== 'new'}
        <EmptyState
          icon="template"
          title="No templates yet"
          description="Morning, Evening, Close: save the shifts you use every week."
          align="start"
          class="px-6 py-6"
        />
      {:else}
        <ul class="divide-y" aria-label="Templates">
          {#each templates as t (t.id)}
            <li
              class={cn(
                'flex items-center gap-3 px-6 py-2.5',
                editing !== 'new' && editing?.id === t.id && 'bg-muted/60',
              )}
            >
              <span
                class={cn('h-8 w-0.75 shrink-0 rounded-full', toneBar(t.color))}
                aria-hidden="true"
              ></span>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-[0.875rem] font-medium text-foreground">{t.name}</span>
                <span class="text-[0.75rem] text-muted-foreground tabular-nums">
                  {t.startTime}–{t.endTime}{isOvernight(t.startTime, t.endTime) ? ' +1' : ''}
                  · {hoursLabel(
                    Math.max(0, (shiftLength(t.startTime, t.endTime) ?? 0) - t.breakMinutes),
                  )}
                  {#if t.breakMinutes}
                    · {t.breakMinutes} min break{/if}
                </span>
              </span>
              {#if !readOnly}
                <IconButton label="Edit {t.name}" icon="edit" size="sm" onclick={() => edit(t)} />
                <IconButton
                  label="Delete {t.name}"
                  icon="trash"
                  size="sm"
                  class="text-muted-foreground hover:text-destructive"
                  onclick={() => {
                    deleting = t;
                    deleteOpen = true;
                  }}
                />
              {/if}
            </li>
          {/each}
        </ul>
      {/if}

      {#if editing && !readOnly}
        <form
          bind:this={formEl}
          class="flex flex-col gap-4 border-t bg-muted/40 px-6 py-5"
          onsubmit={save}
          novalidate
          aria-label={editing === 'new' ? 'New template' : `Edit ${editing.name}`}
        >
          <p class="text-[0.875rem] font-semibold text-foreground">
            {editing === 'new' ? 'New template' : `Edit ${editing.name}`}
          </p>
          <Field.Root invalid={touched && !!errors.name} required>
            <Field.Label>Name</Field.Label>
            <Input bind:value={name} maxlength={100} placeholder="Morning" />
            {#if touched && errors.name}<Field.Error>{errors.name}</Field.Error>{/if}
          </Field.Root>
          <div class="flex flex-wrap items-start gap-x-3 gap-y-3">
            <Field.Root invalid={touched && !!errors.times} required class="w-32">
              <Field.Label>Start</Field.Label>
              <TimeInput bind:value={start} class="w-full" />
            </Field.Root>
            <Field.Root invalid={touched && !!errors.times} required class="w-32">
              <Field.Label>End</Field.Label>
              <TimeInput bind:value={end} class="w-full" />
              {#if touched && errors.times}<Field.Error>{errors.times}</Field.Error
                >{:else if isOvernight(start, end)}<Field.Description
                  >Ends the next day.</Field.Description
                >{/if}
            </Field.Root>
            <Field.Root invalid={!!errors.break} class="w-28">
              <Field.Label>Break (min)</Field.Label>
              <Input
                type="number"
                inputmode="numeric"
                min={0}
                max={SHIFT_BREAK_MAX}
                step={5}
                bind:value={breakMins}
                class="tabular-nums"
              />
              {#if errors.break}<Field.Error>{errors.break}</Field.Error>{/if}
            </Field.Root>
          </div>
          <div class="flex flex-col gap-2">
            <p id="tpl-colour" class="text-sm font-medium text-foreground">Colour</p>
            <OptionGroup
              mode="single"
              size="round"
              aria-labelledby="tpl-colour"
              value={color}
              onChange={(v) => (color = v as ShiftTemplateTone)}
              options={SHIFT_TEMPLATE_TONES.map((t) => ({
                value: t,
                label: TONE_NAMES[t],
                swatch: toneBar(t),
              }))}
            />
          </div>
          {#if formError}<Alert tone="destructive">{formError}</Alert>{/if}
          <div class="flex justify-end gap-2">
            <Button type="button" variant="outline" onclick={() => (editing = null)}>Discard</Button
            >
            <Button type="submit" loading={busy}
              >{editing === 'new' ? 'Add template' : 'Save template'}</Button
            >
          </div>
        </form>
      {/if}
    </div>

    <Dialog.Footer class="flex-row items-center gap-2 border-t px-6 py-4 sm:justify-between">
      {#if !readOnly && editing === null && !loading && !error}
        <Button variant="outline" onclick={() => edit('new')}
          ><Icon name="plus" size={16} />New template</Button
        >
      {:else}<span></span>{/if}
      <Button variant="ghost" onclick={() => (open = false)}>Done</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

{#if deleting}
  <ConfirmDialog
    bind:open={deleteOpen}
    title="Delete “{deleting.name}”?"
    description="Shifts already on the rota keep their times; they just lose the template’s name and colour."
    confirmLabel="Delete template"
    tone="destructive"
    busy={deleteBusy}
    onConfirm={doDelete}
  />
{/if}
