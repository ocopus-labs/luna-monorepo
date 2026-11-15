<script lang="ts">
  import {
    choiceErrors,
    defaultChoices,
    toggleAddOn,
    toggleGroupOption,
    toggleRemoval,
    unitMenuPriceMinor,
    MAX_NOTES_LENGTH,
    groupRuleText,
    type LineChoices,
    type PosItem,
    type PosOption,
  } from '@ocopus/client-core';
  import {
    Badge,
    Button,
    Field,
    Icon,
    IconButton,
    Img,
    OptionGroup,
    QuantityStepper,
    Textarea,
    VegMark,
    cn,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { cloudImage } from '$lib/media/image';
  import { onMount, tick } from 'svelte';
  import { money } from './money';
  import { variantPickDetail } from './variant-stock';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The modifier panel (pos-redesign-brief §7): it takes the menu's place so
   * the ticket stays in view. Required groups first, then optional ones,
   * "Leave out" and a note. One 56 px control everywhere. The same rules as
   * the server apply (required, min, max, options off today), but nothing is
   * red until Add is pressed: then the first unmet group scrolls into view
   * and says what it needs.
   */
  interface Props {
    item: PosItem;
    currency: string;
    initial?: LineChoices | null;
    /** CAT-9: the picks a new line starts from (a scanned variant); `initial` edits a line. */
    start?: LineChoices | null;
    initialQuantity?: number;
    focusNote?: boolean;
    onSubmit: (choices: LineChoices, quantity: number) => void;
    onBack: () => void;
    /** Stock says this option is out (still pickable: the till confirms, D5). */
    optionOut?: (optionId: string) => boolean;
    /** CQ-20 (V-29): pieces on hand of a size / colour; null = not known. */
    variantLeft?: (variantId: string) => number | null;
  }

  let {
    item,
    currency,
    initial = null,
    start = null,
    initialQuantity = 1,
    focusNote = false,
    onSubmit,
    onBack,
    optionOut = () => false,
    variantLeft = () => null,
  }: Props = $props();
  const vertical = $derived(businessVertical());

  // svelte-ignore state_referenced_locally
  let choices = $state<LineChoices>(initial ?? start ?? defaultChoices(item));
  // svelte-ignore state_referenced_locally
  let quantity = $state(initialQuantity);
  // svelte-ignore state_referenced_locally
  let noteOpen = $state(focusNote || !!initial?.notes);
  let tried = $state(false);
  let nudged = $state<string | null>(null);
  let body = $state<HTMLElement | null>(null);
  let noteRef = $state<HTMLTextAreaElement | null>(null);

  const errors = $derived(choiceErrors(item, choices));
  const valid = $derived(Object.keys(errors).length === 0);
  const unit = $derived(unitMenuPriceMinor(item, choices));
  const fm = (minor: bigint) => money(minor, currency);
  const detail = (o: PosOption) => {
    if (!o.isAvailable) return m.pos_mod_not_today();
    const price = o.priceMinor > 0n ? `+${fm(o.priceMinor)}` : undefined;
    if (optionOut(o.id)) return price ? m.pos_mod_out_price({ price }) : m.pos_mod_out();
    return price;
  };
  const opts = (list: readonly PosOption[], full = false, picked: readonly string[] = []) =>
    list.map((o) => ({
      value: o.id,
      label: o.name,
      detail: detail(o),
      disabled: !o.isAvailable || (full && !picked.includes(o.id)),
      ...(o.isAvailable && optionOut(o.id) && { tone: 'warning' as const }),
    }));

  const variants = $derived(item.variants ?? []);
  const variantOptions = $derived(
    variants.map((v) => {
      const pick = variantPickDetail(v, fm(v.priceMinor), {
        out: optionOut(v.id),
        left: variantLeft(v.id),
      });
      return {
        value: v.id,
        label: v.label,
        detail: pick.detail,
        disabled: !v.isAvailable,
        // QA CAT-5: out of stock still sells (the till confirms) but must look it.
        ...(pick.out && { tone: 'warning' as const }),
      };
    }),
  );

  interface Section {
    key: string;
    title: string;
    rule: string;
    required?: boolean;
  }
  const sections = $derived.by((): Section[] => {
    const out: Section[] = [];
    // CAT-9: an item sold by variant (size × colour) needs one picked first.
    if (variants.length)
      out.push({
        key: 'variant',
        title: m.pos_variant_title(),
        rule: m.pos_mod_pick_1_required(),
        required: true,
      });
    if (item.sizes.length)
      out.push({
        key: 'size',
        title: m.pos_mod_size(),
        rule: m.pos_mod_pick_1_required(),
        required: true,
      });
    for (const g of item.groups.filter((g) => g.min > 0)) {
      out.push({
        key: `group:${g.id}`,
        title: g.name,
        rule: m.pos_mod_required({ rule: groupRuleText(g) }),
        required: true,
      });
    }
    if (item.spiceLevels.length)
      out.push({ key: 'spice', title: m.pos_mod_spice(), rule: m.common_optional() });
    for (const g of item.groups.filter((g) => g.min === 0)) {
      out.push({ key: `group:${g.id}`, title: g.name, rule: groupRuleText(g) });
    }
    if (item.addOns.length)
      out.push({ key: 'addons', title: m.pos_mod_addons(), rule: m.common_optional() });
    if (item.removals.length) out.push({ key: 'removals', title: m.pos_mod_leave_out(), rule: '' });
    return out;
  });

  onMount(async () => {
    await tick();
    if (focusNote) noteRef?.focus();
    else body?.querySelector<HTMLElement>('[role="radio"],[aria-pressed]')?.focus();
  });

  async function submit() {
    tried = true;
    if (!valid) {
      const first = sections.find((s) => errors[s.key]) ?? null;
      if (first) {
        const el = body?.querySelector<HTMLElement>(`[data-group="${first.key}"]`);
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        nudged = null;
        await tick();
        nudged = first.key;
        el?.querySelector<HTMLElement>(
          '[role="radio"]:not([data-disabled]),button:not(:disabled)',
        )?.focus();
      } else if (errors.notes) {
        noteOpen = true;
      }
      return;
    }
    onSubmit({ ...choices, notes: choices.notes.trim() }, quantity);
  }

  function keys(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onBack();
      return;
    }
    if (target.tagName === 'TEXTAREA') return;
    if (event.key === 'Enter' && !target.closest('[role="radio"],button')) {
      event.preventDefault();
      void submit();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void submit();
      return;
    }
    // 1–9 picks the n-th option of the focused group.
    if (/^[1-9]$/.test(event.key)) {
      const group = target.closest<HTMLElement>('[data-group]');
      const options = group
        ? [...group.querySelectorAll<HTMLElement>('[role="radio"],[aria-pressed]')]
        : [];
      const option = options[Number(event.key) - 1];
      if (option) {
        event.preventDefault();
        option.click();
        option.focus();
      }
    }
  }

  function setSingle(key: string, v: string) {
    if (key === 'size') choices = { ...choices, sizeId: v };
    else if (key === 'spice')
      choices = { ...choices, spiceLevelId: choices.spiceLevelId === v ? null : v };
    else {
      const g = item.groups.find((x) => `group:${x.id}` === key)!;
      choices = toggleGroupOption({ ...choices, groups: { ...choices.groups, [g.id]: [] } }, g, v);
    }
  }
</script>

<div
  class="flex h-full min-h-0 animate-panel-in flex-col bg-canvas"
  role="region"
  aria-label={m.pos_mod_choices_for({ item: item.name })}
>
  <header class="flex shrink-0 items-center gap-3 px-3 py-3 sm:px-4">
    <IconButton
      label={m.pos_back_to_menu({ vertical })}
      icon="arrow-left"
      onclick={onBack}
      class="shrink-0"
    />
    <div class="mx-auto flex w-full max-w-[40rem] min-w-0 items-center gap-3">
      <Img
        image={cloudImage(item.image, 'thumb')}
        loading="eager"
        class="size-14 shrink-0 rounded-2xl object-cover shadow-xs"
      />
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <h2 class="flex items-center gap-2 text-lg leading-6 font-semibold text-foreground">
          <VegMark veg={item.isVegetarian} />
          <span class="truncate">{item.name}</span>
        </h2>
        {#if item.description}
          <p class="line-clamp-1 text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
            {item.description}
          </p>
        {:else}
          <p class="text-[0.8125rem] text-muted-foreground tabular-nums">
            {m.pos_mod_from_price({ price: fm(item.priceMinor) })}
          </p>
        {/if}
      </div>
      <div class="flex shrink-0 flex-col items-end leading-tight" aria-live="polite">
        <span class="text-xs text-muted-foreground">{m.pos_mod_total()}</span>
        <span class="text-xl font-bold text-foreground tabular-nums" data-running-total
          >{fm(unit * BigInt(quantity))}</span
        >
      </div>
    </div>
  </header>

  <div
    bind:this={body}
    class="min-h-0 flex-1 overflow-y-auto px-4 py-2 sm:px-6"
    role="presentation"
    onkeydown={keys}
  >
    <div
      class="@container mx-auto flex w-full max-w-[40rem] flex-col divide-y divide-border/70 pb-4"
    >
      {#each sections as section (section.key)}
        {@const error = tried ? errors[section.key] : undefined}
        <section
          class="flex flex-col gap-3 py-4"
          data-group={section.key}
          aria-labelledby="mod-{section.key}"
        >
          <div
            class={cn(
              'flex items-center justify-between gap-3',
              nudged === section.key && 'animate-nudge',
            )}
          >
            <h3
              id="mod-{section.key}"
              class="text-[0.9375rem] leading-5 font-semibold text-foreground"
            >
              {section.title}
            </h3>
            {#if section.rule}
              {@const met = section.required && !errors[section.key]}
              <Badge
                tone={error ? 'destructive' : met ? 'success' : 'neutral'}
                class="shrink-0 gap-1"
                data-rule-met={met ? '' : undefined}
              >
                {#if met}<Icon name="check" size={16} />{/if}{section.rule}
              </Badge>
            {/if}
          </div>
          {#if section.key === 'variant'}
            <OptionGroup
              layout="grid"
              mode="single"
              aria-labelledby="mod-variant"
              value={choices.variantId ?? ''}
              onChange={(v) => (choices = { ...choices, variantId: v })}
              options={variantOptions}
            />
          {:else if section.key === 'size'}
            <OptionGroup
              layout="grid"
              mode="single"
              aria-labelledby="mod-size"
              value={choices.sizeId ?? ''}
              onChange={(v) => setSingle('size', v)}
              options={opts(item.sizes)}
            />
          {:else if section.key === 'spice'}
            <OptionGroup
              layout="grid"
              mode="single"
              aria-labelledby="mod-spice"
              value={choices.spiceLevelId ?? ''}
              onChange={(v) => setSingle('spice', v)}
              options={opts(item.spiceLevels)}
            />
          {:else if section.key === 'addons'}
            <OptionGroup
              layout="grid"
              mode="multi"
              aria-labelledby="mod-addons"
              value={choices.addOnIds}
              onChange={(v) => (choices = toggleAddOn(choices, item, v))}
              options={opts(item.addOns)}
            />
          {:else if section.key === 'removals'}
            <OptionGroup
              layout="grid"
              mode="multi"
              aria-labelledby="mod-removals"
              value={choices.removals}
              onChange={(v) => (choices = toggleRemoval(choices, item, v))}
              options={item.removals.map((r) => ({ value: r, label: m.pos_mod_no({ item: r }) }))}
            />
          {:else}
            {@const g = item.groups.find((x) => `group:${x.id}` === section.key)!}
            {@const picked = choices.groups[g.id] ?? []}
            {#if g.max === 1}
              <OptionGroup
                layout="grid"
                mode="single"
                aria-labelledby="mod-{section.key}"
                value={picked[0] ?? ''}
                onChange={(v) => setSingle(section.key, v)}
                options={opts(g.options)}
              />
            {:else}
              <OptionGroup
                layout="grid"
                mode="multi"
                aria-labelledby="mod-{section.key}"
                value={picked}
                onChange={(v) => (choices = toggleGroupOption(choices, g, v))}
                options={opts(g.options, picked.length >= g.max, picked)}
              />
              {#if picked.length >= g.max}
                <p class="text-[0.8125rem] text-muted-foreground">
                  {m.pos_mod_up_to({ max: g.max })}
                </p>
              {/if}
            {/if}
          {/if}
          {#if error}
            <p class="flex items-center gap-1.5 text-sm font-medium text-destructive" role="alert">
              <Icon name="error" size={16} />{error}
            </p>
          {/if}
        </section>
      {/each}

      <section class="py-3" data-group="note">
        {#if noteOpen}
          <Field.Root invalid={tried && !!errors.notes}>
            <Field.Label>{m.pos_mod_note_label({ vertical: vertical })}</Field.Label>
            <Textarea
              bind:ref={noteRef}
              rows={2}
              maxlength={MAX_NOTES_LENGTH}
              placeholder={m.pos_mod_note_placeholder()}
              value={choices.notes}
              oninput={(e) => (choices = { ...choices, notes: e.currentTarget.value })}
            />
            {#if tried && errors.notes}<Field.Error message={errors.notes} />{/if}
          </Field.Root>
        {:else}
          <Button
            variant="link"
            class="h-12 px-0"
            onclick={async () => {
              noteOpen = true;
              await tick();
              noteRef?.focus();
            }}
          >
            <Icon name="plus" />{m.pos_mod_add_note({ vertical: vertical })}
          </Button>
        {/if}
      </section>
    </div>
  </div>

  <footer
    class="flex shrink-0 items-center justify-center gap-3 border-t border-border/70 bg-card px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-6"
  >
    <QuantityStepper
      value={quantity}
      label={item.name}
      size="compact"
      onValueChange={(v) => (quantity = v)}
    />
    <Button
      class="h-14 min-w-0 flex-1 rounded-2xl text-base font-semibold tabular-nums shadow-sm sm:max-w-[30rem]"
      onclick={submit}
      aria-keyshortcuts="Control+Enter"
    >
      <span class="truncate"
        >{initial
          ? m.pos_mod_update_amount({ amount: fm(unit * BigInt(quantity)) })
          : m.pos_tile_add({ amount: fm(unit * BigInt(quantity)) })}</span
      >
    </Button>
  </footer>
</div>
