<script lang="ts">
  import { Badge, Checkbox, Field, RadioGroup, Textarea, cn } from '@ocopus/ui';
  import { groupRule, toggleChoice, type MenuItem, type Selection } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { menuMoney as money } from './customer.svelte';
  import { groupName, optionName } from './menu-text';

  /**
   * A dish's choices (brief §3.1): each option group with its rule, the
   * removals and a note. Shared by the item sheet and the dish page (CX2).
   * A group with a problem is marked once `showProblems` is set (after a
   * tap on Add); the caller scrolls to `[data-group]`.
   */
  interface Props {
    item: MenuItem;
    currency: string;
    selection: Selection;
    removals: string[];
    note: string;
    problems: Record<string, string>;
    showProblems: boolean;
    /** The group headings' level: 3 under the sheet's title, 2 on the dish page. */
    headingLevel?: 2 | 3;
    /** Section padding (the sheet's 20 px gutter; the page sets its own). */
    class?: string;
  }

  let {
    item,
    currency,
    selection = $bindable(),
    removals = $bindable(),
    note = $bindable(),
    problems,
    showProblems,
    headingLevel = 3,
    class: className = 'px-5',
  }: Props = $props();

  const priceDelta = (p: number) => (p > 0 ? `+${money(p, currency)}` : '');
</script>

{#each item.groups as group (group.id)}
  {@const picked = selection[group.id] ?? []}
  {@const problem = showProblems ? problems[group.id] : undefined}
  <section
    class={cn('border-t border-border py-4', className)}
    data-group={group.id}
    aria-labelledby={`g-${group.id}`}
  >
    <div class="flex items-baseline justify-between gap-3">
      <svelte:element this={`h${headingLevel}`} id={`g-${group.id}`} class="text-base font-semibold">
        {groupName(group, i18n.locale)}
      </svelte:element>
      <Badge
        tone={problem
          ? 'destructive'
          : group.min > 0 && !problems[group.id]
            ? 'success'
            : 'neutral'}
      >
        {problem ?? groupRule(group)}
      </Badge>
    </div>
    {#if group.max === 1}
      <RadioGroup
        class="mt-2"
        aria-labelledby={`g-${group.id}`}
        value={picked[0] ?? ''}
        options={group.options.map((o) => ({
          value: o.id,
          label: optionName(o, i18n.locale),
          disabled: !o.isAvailable,
          description: o.isAvailable ? undefined : m.store_item_sold_out(),
        }))}
        onValueChange={(v) => (selection = { ...selection, [group.id]: [v] })}
      >
        {#snippet trailing(option)}
          {@const o = group.options.find((x) => x.id === option.value)}
          <span class="text-sm text-muted-foreground tabular-nums">
            {o ? priceDelta(o.price) : ''}
          </span>
        {/snippet}
      </RadioGroup>
    {:else}
      <ul class="mt-2 flex flex-col">
        {#each group.options as o (o.id)}
          {@const on = picked.includes(o.id)}
          <li>
            <Field.Root
              class={cn(
                'flex min-h-12 flex-row items-center gap-3 py-1',
                !o.isAvailable && 'opacity-60',
              )}
              disabled={!o.isAvailable || (!on && picked.length >= group.max)}
            >
              <Checkbox
                checked={on}
                onCheckedChange={() => (selection = toggleChoice(group, selection, o.id))}
              />
              <Field.Label class="flex-1 cursor-pointer text-sm font-medium">
                {optionName(o, i18n.locale)}{#if !o.isAvailable}<span
                    class="ml-1 text-muted-foreground">{m.store_item_option_sold_out()}</span
                  >{/if}
              </Field.Label>
              <span class="text-sm text-muted-foreground tabular-nums"
                >{priceDelta(o.price)}</span
              >
            </Field.Root>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/each}

{#if item.removals.length > 0}
  <section class={cn('border-t border-border py-4', className)} aria-labelledby="g-removals">
    <svelte:element this={`h${headingLevel}`} id="g-removals" class="text-base font-semibold">{m.store_item_leave_out()}</svelte:element>
    <ul class="mt-2 flex flex-col">
      {#each item.removals as r (r)}
        <li>
          <Field.Root class="flex min-h-12 flex-row items-center gap-3 py-1">
            <Checkbox
              checked={removals.includes(r)}
              onCheckedChange={(c) =>
                (removals = c ? [...removals, r] : removals.filter((x) => x !== r))}
            />
            <Field.Label class="flex-1 cursor-pointer text-sm font-medium">
              {m.store_line_without({ item: r })}
            </Field.Label>
          </Field.Root>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<section class={cn('border-t border-border py-4', className)}>
  <Field.Root>
    <Field.Label class="text-base font-semibold">{m.store_item_note_label()}</Field.Label>
    <Textarea
      bind:value={note}
      rows={2}
      maxlength={200}
      placeholder={m.store_item_note_placeholder()}
      class="mt-2 text-base"
    />
  </Field.Root>
</section>
