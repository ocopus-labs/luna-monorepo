<script lang="ts" generics="T">
  import { tick, type Snippet } from 'svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';

  /**
   * A list the user reorders by dragging a handle or by keyboard (PRD 08
   * NFR: every reorder has a keyboard path). Rows are plain items divided by
   * hairlines; the consumer renders each row and places `handle` in it.
   *
   * Keyboard on a handle: Space/Enter picks the item up, Arrow Up/Down moves
   * it, Space/Enter drops it, Escape puts everything back. Alt+Arrow moves
   * one step without picking up. Every step is announced politely. The list
   * is controlled: `onReorder` receives the new order and the caller passes
   * it back as `items`.
   */
  interface Props {
    items: T[];
    key: (item: T) => string;
    label: (item: T) => string;
    onReorder: (next: T[]) => void;
    listLabel: string;
    disabled?: boolean;
    class?: string;
    row: Snippet<[{ item: T; index: number; handle: Snippet }]>;
  }

  let {
    items,
    key,
    label,
    onReorder,
    listLabel,
    disabled = false,
    class: className,
    row,
  }: Props = $props();

  const uid = $props.id();
  const instructionsId = `${uid}-reorder-help`;

  let list = $state<HTMLOListElement | null>(null);
  let grabbed = $state<string | null>(null);
  let original: T[] | null = null;
  let announcement = $state('');
  let dragging = $state<string | null>(null);

  const position = (k: string, order: T[] = items) => ({
    position: order.findIndex((i) => key(i) === k) + 1,
    total: order.length,
  });

  function nameOf(k: string): string {
    const item = items.find((i) => key(i) === k);
    return item ? label(item) : '';
  }

  function moved(from: number, to: number): T[] {
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item as T);
    return next;
  }

  async function focusHandle(k: string) {
    await tick();
    list?.querySelector<HTMLElement>(`[data-reorder-handle="${CSS.escape(k)}"]`)?.focus();
  }

  function move(k: string, delta: number) {
    const from = items.findIndex((i) => key(i) === k);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= items.length) return;
    const next = moved(from, to);
    onReorder(next);
    announcement = m.ui_reorder_moved({ name: nameOf(k), ...position(k, next) });
    void focusHandle(k);
  }

  function onHandleKeydown(event: KeyboardEvent, k: string) {
    if (disabled) return;
    const up = event.key === 'ArrowUp';
    const down = event.key === 'ArrowDown';
    if ((up || down) && (event.altKey || grabbed === k)) {
      event.preventDefault();
      move(k, up ? -1 : 1);
      return;
    }
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (grabbed === k) {
        grabbed = null;
        original = null;
        announcement = m.ui_reorder_dropped({ name: nameOf(k), ...position(k) });
      } else {
        grabbed = k;
        original = [...items];
        announcement = m.ui_reorder_picked_up({ name: nameOf(k), ...position(k) });
      }
      return;
    }
    if (event.key === 'Escape' && grabbed === k) {
      event.preventDefault();
      if (original) onReorder(original);
      grabbed = null;
      original = null;
      announcement = m.ui_reorder_cancelled();
      void focusHandle(k);
    }
  }

  function onHandleBlur(k: string) {
    // Leaving the handle while carrying an item drops it where it is.
    if (grabbed === k && !dragging) {
      grabbed = null;
      original = null;
    }
  }

  // ── Pointer drag ──────────────────────────────────────────────────────

  function onPointerDown(event: PointerEvent, k: string) {
    if (disabled || event.button !== 0) return;
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture?.(event.pointerId);
    dragging = k;
    announcement = m.ui_reorder_picked_up({ name: nameOf(k), ...position(k) });
  }

  function onPointerMove(event: PointerEvent) {
    if (!dragging || !list) return;
    const rows = [...list.querySelectorAll<HTMLElement>(':scope > li')];
    const from = items.findIndex((i) => key(i) === dragging);
    if (from < 0) return;
    let to = from;
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i]!.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (i < from && event.clientY < mid) {
        to = i;
        break;
      }
      if (i > from && event.clientY > mid) to = i;
    }
    if (to !== from) onReorder(moved(from, to));
  }

  function onPointerUp(event: PointerEvent) {
    if (!dragging) return;
    (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
    announcement = m.ui_reorder_dropped({ name: nameOf(dragging), ...position(dragging) });
    dragging = null;
  }
</script>

<ol bind:this={list} aria-label={listLabel} class={cn('flex flex-col divide-y', className)}>
  {#each items as item, index (key(item))}
    {@const k = key(item)}
    {#snippet handle()}
      <IconButton
        icon="drag"
        size="sm"
        label={m.ui_reorder_move({ name: label(item) })}
        aria-describedby={instructionsId}
        aria-pressed={grabbed === k}
        {disabled}
        data-reorder-handle={k}
        class="cursor-grab touch-none active:cursor-grabbing"
        onkeydown={(event: KeyboardEvent) => onHandleKeydown(event, k)}
        onblur={() => onHandleBlur(k)}
        onpointerdown={(event: PointerEvent) => onPointerDown(event, k)}
        onpointermove={onPointerMove}
        onpointerup={onPointerUp}
        onpointercancel={onPointerUp}
      />
    {/snippet}
    <li
      data-grabbed={grabbed === k || dragging === k ? '' : undefined}
      class="transition-colors data-[grabbed]:bg-accent/60"
    >
      {@render row({ item, index, handle })}
    </li>
  {/each}
</ol>
<p id={instructionsId} class="sr-only">
  {m.ui_reorder_help()}
</p>
<p class="sr-only" aria-live="polite" role="status" data-reorder-status>{announcement}</p>
