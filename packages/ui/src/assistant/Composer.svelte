<script lang="ts">
  import type { Snippet } from 'svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import { cn } from '../utils';

  /**
   * The assistant's input surface (assistant brief §5.0): an auto-growing text
   * area (1–8 lines) in a bordered box with one send button, the only place
   * the business accent appears. While an answer streams the send button
   * becomes Stop. Enter sends and Shift+Enter adds a line on a keyboard
   * device; on touch the button is the only way to send.
   *
   * `disabledReason` disables the field and replaces the placeholder with the
   * reason, which screen readers also read as the field's description.
   */
  interface Props {
    value?: string;
    placeholder?: string;
    /** Accessible name of the field. */
    label?: string;
    disabledReason?: string | null;
    streaming?: boolean;
    /** Sending is blocked (e.g. empty) without disabling typing. */
    canSend?: boolean;
    maxLength?: number;
    onSend?: () => void;
    onStop?: () => void;
    /** A line above the field (allowance, read-only, waiting approvals). */
    above?: Snippet;
    ref?: HTMLTextAreaElement | null;
    class?: string;
  }

  let {
    value = $bindable(''),
    placeholder = 'Ask about orders, menu, stock or team',
    label = 'Message the assistant',
    disabledReason = null,
    streaming = false,
    canSend = true,
    maxLength = 8000,
    onSend,
    onStop,
    above,
    ref = $bindable(null),
    class: className,
  }: Props = $props();

  const uid = $props.id();
  const disabled = $derived(!!disabledReason);
  const empty = $derived(!value.trim());
  const over = $derived(value.length > maxLength);
  const sendable = $derived(!disabled && !streaming && !empty && !over && canSend);

  function coarsePointer(): boolean {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  }

  function send() {
    if (sendable) onSend?.();
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    if (coarsePointer()) return;
    event.preventDefault();
    send();
  }
</script>

<div class={cn('flex flex-col gap-2', className)}>
  {#if above}{@render above()}{/if}
  <div
    class={cn(
      'flex items-end gap-2 rounded-xl border bg-card p-2 shadow-xs transition-colors',
      'focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/25',
      disabled && 'bg-muted/50',
    )}
  >
    <textarea
      bind:this={ref}
      bind:value
      id={`${uid}-field`}
      rows="1"
      aria-label={label}
      aria-describedby={disabled ? `${uid}-reason` : over ? `${uid}-over` : undefined}
      aria-invalid={over || undefined}
      placeholder={disabledReason ?? placeholder}
      {disabled}
      {onkeydown}
      class={cn(
        'max-h-[12.5rem] min-h-11 flex-1 resize-none bg-transparent px-2 py-2.5 text-base text-foreground [field-sizing:content] outline-none',
        'placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-[0.9375rem]',
      )}
    ></textarea>
    {#if streaming}
      <IconButton label="Stop" icon="stop" variant="outline" onclick={() => onStop?.()} />
    {:else}
      <IconButton
        label="Send"
        icon="send"
        variant="primary"
        disabled={!sendable}
        onclick={send}
      />
    {/if}
  </div>
  {#if disabled}<span id={`${uid}-reason`} class="sr-only">{disabledReason}</span>{/if}
  {#if over}
    <p id={`${uid}-over`} class="px-1 text-xs text-destructive">
      {value.length.toLocaleString('en-IN')} of {maxLength.toLocaleString('en-IN')} characters. Shorten
      the message to send it.
    </p>
  {/if}
</div>
