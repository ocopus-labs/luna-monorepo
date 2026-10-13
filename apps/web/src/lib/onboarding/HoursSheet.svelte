<script lang="ts">
  import { WEEKDAYS } from '@ocopus/domain/browser';
  import {
    fromWeekHours,
    toPresentedError,
    toWeekHours,
    updateBusinessSettings,
    validateDayHours,
    type BusinessRecord,
    type WeekHours,
  } from '@ocopus/client-core';
  import { Alert, Button, Field, Sheet, Switch, TimeInput } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Opening hours editor (`settings.businessHours`), opened from the review's
   * "Recommended next". Times are the business's local wall clock; a closing
   * time before the opening time runs past midnight.
   */
  interface Props {
    open: boolean;
    business: BusinessRecord;
    onSaved: (business: BusinessRecord) => void;
  }

  let { open = $bindable(false), business, onSaved }: Props = $props();
  let week = $state<WeekHours>(toWeekHours(null));
  let saving = $state(false);
  let failure = $state<string | null>(null);
  let tried = $state(false);

  $effect(() => {
    if (open) {
      week = toWeekHours(business.businessHours);
      failure = null;
      tried = false;
    }
  });

  const problems = $derived(
    Object.fromEntries(WEEKDAYS.map((d) => [d, validateDayHours(week[d])])),
  );
  const crossesMidnight = (d: (typeof WEEKDAYS)[number]) =>
    !week[d].closed && week[d].close < week[d].open && !problems[d];

  function copyMonday() {
    const m = week.Monday;
    for (const d of WEEKDAYS) week[d] = { ...m };
  }

  async function save() {
    tried = true;
    failure = null;
    if (WEEKDAYS.some((d) => problems[d])) return;
    saving = true;
    try {
      const saved = await updateBusinessSettings(browserStaffClient(), business.id, {
        businessHours: fromWeekHours(week),
      });
      onSaved(saved);
      open = false;
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      saving = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(32rem,100%)] flex-col gap-0 p-0">
    <Sheet.Header class="border-b px-6 py-5">
      <Sheet.Title>Opening hours</Sheet.Title>
      <Sheet.Description
        >In {business.timezone.replace(/_/g, ' ')}. Used for online orders and reservations.</Sheet.Description
      >
    </Sheet.Header>
    <div class="flex-1 overflow-y-auto px-6 py-4">
      {#if failure}<Alert tone="destructive" class="mb-4">{failure}</Alert>{/if}
      <ul class="flex flex-col divide-y">
        {#each WEEKDAYS as day (day)}
          <li class="flex flex-col gap-2 py-3">
            <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Field.Root orientation="horizontal" class="w-36">
                <Switch
                  checked={!week[day].closed}
                  onCheckedChange={(v) => (week[day] = { ...week[day], closed: !v })}
                />
                <Field.Label>{day}</Field.Label>
              </Field.Root>
              {#if week[day].closed}
                <span class="text-sm text-muted-foreground">Closed</span>
              {:else}
                <div class="flex items-center gap-2">
                  <TimeInput class="w-28" aria-label="{day} opens" bind:value={week[day].open} />
                  <span class="text-sm text-muted-foreground" aria-hidden="true">to</span>
                  <TimeInput class="w-28" aria-label="{day} closes" bind:value={week[day].close} />
                </div>
              {/if}
            </div>
            {#if tried && problems[day]}
              <p class="text-sm font-medium text-destructive">{problems[day]}</p>
            {:else if crossesMidnight(day)}
              <p class="text-xs text-muted-foreground">Closes after midnight.</p>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
    <div class="flex items-center justify-between gap-3 border-t px-6 py-4">
      <Button variant="ghost" size="sm" onclick={copyMonday}>Copy Monday to all days</Button>
      <Button loading={saving} onclick={save}>{saving ? 'Saving…' : 'Save hours'}</Button>
    </div>
  </Sheet.Content>
</Sheet.Root>
