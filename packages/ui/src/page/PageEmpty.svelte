<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/registry';
  import { cn } from '../utils';

  /**
   * EmptyState v2 (UI-1 draft, archetypes.md §5). Four kinds, never a wall
   * of zeros:
   *
   * - `first-run`: nothing exists yet. Says what will appear here and the
   *   one next step. `preview` may show the shape of what is coming, hatched
   *   (R16: hatch = "not yet").
   * - `filtered`: rows exist but the filters hide them all. One line, the
   *   filter named, "Clear filters". No illustration.
   * - `locked`: the plan doesn't include it. What it does, the plan that
   *   has it, one action. No plan jargon beyond the plan's name.
   * - `restricted`: the person's role can't see it. Who can, no action.
   *
   * Pass the action only when the person may take it.
   */
  interface Props {
    kind: 'first-run' | 'filtered' | 'locked' | 'restricted';
    title: string;
    description?: string;
    icon?: IconName;
    actions?: Snippet;
    /** `filtered`: clears the filters (the default action). */
    onClear?: () => void;
    /** `first-run`: a hatched sketch of what will be here. */
    preview?: Snippet;
    level?: 2 | 3 | 4;
    class?: string;
  }

  let {
    kind,
    title,
    description,
    icon,
    actions,
    onClear,
    preview,
    level = 3,
    class: className,
  }: Props = $props();

  const glyph = $derived<IconName>(
    icon ??
      (kind === 'filtered'
        ? 'filter'
        : kind === 'locked'
          ? 'lock'
          : kind === 'restricted'
            ? 'eye-off'
            : 'info'),
  );
</script>

{#if kind === 'filtered' || kind === 'restricted'}
  <div
    data-slot="page-empty"
    data-kind={kind}
    role={kind === 'filtered' ? 'status' : undefined}
    class={cn(
      'flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-dashed px-1 py-5',
      className,
    )}
  >
    <span
      class="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
    >
      <Icon name={glyph} size={20} />
    </span>
    <div class="flex min-w-0 flex-1 flex-col gap-0.5">
      <svelte:element this={`h${level}`} class="text-sm font-semibold text-foreground">
        {title}
      </svelte:element>
      {#if description}<p class="text-[0.8125rem] text-pretty text-muted-foreground">
          {description}
        </p>{/if}
    </div>
    {#if actions}
      <div class="flex flex-wrap gap-2">{@render actions()}</div>
    {:else if kind === 'filtered' && onClear}
      <Button variant="outline" size="sm" onclick={onClear}>
        <Icon name="close" size={16} />{m.ui_datatable_clear_filters()}
      </Button>
    {/if}
  </div>
{:else}
  <div
    data-slot="page-empty"
    data-kind={kind}
    class={cn(
      'grid items-center gap-8 py-8',
      preview && '@container md:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]',
      className,
    )}
  >
    <div class="flex flex-col items-start gap-4">
      <span
        class={cn(
          'flex size-12 items-center justify-center rounded-2xl',
          kind === 'locked' ? 'bg-muted text-muted-foreground' : 'bg-accent text-accent-foreground',
        )}
      >
        <Icon name={glyph} variant="duotone" size={24} />
      </span>
      <div class="flex flex-col gap-1.5">
        <svelte:element
          this={`h${level}`}
          class="text-lg leading-7 font-semibold tracking-[-0.01em] text-balance text-foreground"
        >
          {title}
        </svelte:element>
        {#if description}
          <p class="max-w-[52ch] text-sm leading-5 text-pretty text-muted-foreground">
            {description}
          </p>
        {/if}
      </div>
      {#if actions}<div class="flex flex-wrap gap-2">{@render actions()}</div>{/if}
    </div>
    {#if preview}
      <div aria-hidden="true" class="pointer-events-none min-w-0 text-border select-none">
        {@render preview()}
      </div>
    {/if}
  </div>
{/if}
