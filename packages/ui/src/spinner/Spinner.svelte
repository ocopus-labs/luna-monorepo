<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';

  interface Props {
    /** Announced to screen readers; omit only when a visible label is next to it. */
    label?: string | null;
    class?: string;
  }

  let { label: given, class: className }: Props = $props();
  // `null` = decorative (no status role); omitted = "Loading" in the UI language.
  const label = $derived(given === undefined ? m.common_loading() : given);
</script>

<span
  role={label ? 'status' : undefined}
  class={cn('inline-flex items-center justify-center', className)}
>
  <svg
    class="size-[1em] motion-safe:animate-spin"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.25" stroke-width="3" />
    <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
  </svg>
  {#if label}<span class="sr-only">{label}</span>{/if}
</span>
