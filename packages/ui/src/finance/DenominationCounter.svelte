<script lang="ts" module>
  export interface DenominationRow {
    /** Stable key sent to the API (`note_500`). */
    key: string;
    /** "₹500" */
    label: string;
    kind: 'note' | 'coin';
  }
</script>

<script lang="ts">
  import IconButton from '../icon-button/IconButton.svelte';
  import Input from '../input/Input.svelte';
  import { cn } from '../utils';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Count notes and coins at the till (finance-brief §5.2, FIN-FR-25): one
   * row per denomination, `label · − [qty] + · line total`, 48 px targets.
   * Type a count or use −/+ (or ↑/↓ in the field). Counts are whole numbers
   * ≥ 0; the caller formats the line totals and the counted figure.
   */
  interface Props {
    denominations: readonly DenominationRow[];
    counts: Record<string, number>;
    /** "₹2,000.00" for `count` of `key`. */
    lineTotal: (key: string, count: number) => string;
    disabled?: boolean;
    max?: number;
    class?: string;
  }

  let {
    denominations,
    counts = $bindable(),
    lineTotal,
    disabled = false,
    max = 9999,
    class: className,
  }: Props = $props();

  const groups = $derived(
    [
      {
        kind: 'note' as const,
        title: m.ui_cc_cash_notes(),
        rows: denominations.filter((d) => d.kind === 'note'),
      },
      {
        kind: 'coin' as const,
        title: m.ui_cc_cash_coins(),
        rows: denominations.filter((d) => d.kind === 'coin'),
      },
    ].filter((g) => g.rows.length > 0),
  );

  function set(key: string, value: number) {
    const n = Math.max(0, Math.min(max, Math.trunc(Number.isFinite(value) ? value : 0)));
    counts = { ...counts, [key]: n };
  }

  function onInput(key: string, input: HTMLInputElement) {
    const digits = input.value.replace(/\D+/g, '');
    set(key, digits ? Number(digits) : 0);
    // Keep the field showing what was counted, never stray characters.
    const shown = counts[key] ? String(counts[key]) : '';
    if (input.value !== shown) input.value = shown;
  }

  function onKey(key: string, event: KeyboardEvent) {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      set(key, (counts[key] ?? 0) + 1);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      set(key, (counts[key] ?? 0) - 1);
    }
  }
</script>

<div class={cn('flex flex-col gap-4', className)} data-denomination-counter>
  {#each groups as g (g.kind)}
    <fieldset class="flex flex-col">
      <legend class="pb-1 text-[0.75rem] font-medium tracking-wide text-muted-foreground uppercase"
        >{g.title}</legend
      >
      <ul class="divide-y border-y">
        {#each g.rows as d (d.key)}
          {@const n = counts[d.key] ?? 0}
          {@const name = `${d.label} ${d.kind === 'coin' ? 'coins' : 'notes'}`}
          <li class="flex items-center gap-2 py-1.5">
            <span class="w-16 shrink-0 text-[0.9375rem] font-semibold text-foreground tabular-nums"
              >{d.label}</span
            >
            <span class="flex items-center gap-1">
              <IconButton
                label={m.ui_cc_cash_fewer({ name })}
                icon="minus"
                variant="outline"
                size="touch"
                disabled={disabled || n <= 0}
                onclick={() => set(d.key, n - 1)}
              />
              <Input
                inputmode="numeric"
                aria-label={m.ui_cc_cash_count({ name })}
                class="h-12 w-16 text-center text-base tabular-nums"
                value={n === 0 ? '' : String(n)}
                placeholder="0"
                {disabled}
                oninput={(e) => onInput(d.key, e.currentTarget as HTMLInputElement)}
                onkeydown={(e) => onKey(d.key, e)}
              />
              <IconButton
                label={m.ui_cc_cash_more({ name })}
                icon="plus"
                variant="outline"
                size="touch"
                disabled={disabled || n >= max}
                onclick={() => set(d.key, n + 1)}
              />
            </span>
            <span
              class={cn(
                'ml-auto text-right text-[0.9375rem] tabular-nums',
                n > 0 ? 'text-foreground' : 'text-muted-foreground',
              )}
              aria-live="off">{lineTotal(d.key, n)}</span
            >
          </li>
        {/each}
      </ul>
    </fieldset>
  {/each}
</div>
