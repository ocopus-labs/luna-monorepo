<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * The save bar of a settings form or editor (from PO new):
   * stuck to the bottom of the content surface while anything is unsaved,
   * one Save for the whole page with Discard beside it, and the state in
   * words on the left.
   * Save is the only filled primary on the page; it is disabled, not
   * hidden, while nothing has changed.
   */
  interface Props {
    /** How many settings differ from the saved ones. */
    changes: number;
    saving?: boolean;
    /** A save error in words (shown in place of the count). */
    error?: string | null;
    onSave?: () => void;
    onDiscard?: () => void;
    /** Extra words on the left (what the change will do). */
    summary?: Snippet;
    /** `data-testid` of the Save button (an app's e2e hook). */
    saveTestId?: string;
    class?: string;
  }

  let {
    changes,
    saving = false,
    error = null,
    onSave,
    onDiscard,
    summary,
    saveTestId,
    class: className,
  }: Props = $props();
</script>

<div
  data-slot="form-footer"
  class={cn(
    'z-10 mt-10 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 py-3 backdrop-blur-sm',
    // Stuck to the bottom only while there is something to save, so a saved
    // form never covers its own last rows. Inside a shell it stops above the
    // phone's floating bottom nav (CQ-19: Save sat under it and a tap there
    // opened More); `--shell-bottom-inset` is 0 everywhere else.
    (changes > 0 || error) && 'sticky bottom-[var(--shell-bottom-inset,0px)]',
    className,
  )}
>
  <p
    class={cn(
      'flex min-w-0 flex-wrap items-center gap-2 text-[0.8125rem]',
      error ? 'text-destructive' : changes > 0 ? 'text-foreground' : 'text-muted-foreground',
    )}
    aria-live="polite"
  >
    {#if error}
      <Icon name="warning" size={16} />{error}
    {:else if changes > 0}
      <span class="size-2 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
      {m.ui_page_form_unsaved({ count: changes })}
    {:else}
      <Icon name="check" size={16} />{m.ui_page_form_saved()}
    {/if}
    {#if summary}<span class="text-muted-foreground">{@render summary()}</span>{/if}
  </p>
  <div class="flex items-center gap-2">
    <Button variant="ghost" disabled={changes === 0 || saving} onclick={onDiscard}
      >{m.common_discard()}</Button
    >
    <Button disabled={changes === 0 || saving} onclick={onSave} data-testid={saveTestId}>
      {#if saving}<Icon name="refresh" size={16} class="motion-safe:animate-spin" />{/if}
      {m.common_save()}
    </Button>
  </div>
</div>
