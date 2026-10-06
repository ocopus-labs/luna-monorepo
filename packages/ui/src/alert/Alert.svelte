<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import Info from '@lucide/svelte/icons/info';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  /**
   * An inline message above a form or section (PRD 00 §13.1 Banner/Alert).
   * `info` and `success` are announced politely (`role="status"`);
   * `warning` and `destructive` interrupt (`role="alert"`). Every tone has an
   * icon and text, so colour is never the only signal.
   */
  interface Props {
    tone?: 'info' | 'success' | 'warning' | 'destructive';
    title?: string;
    /** Override the live-region role (`none` for static notes). */
    role?: 'status' | 'alert' | 'none';
    actions?: Snippet;
    children?: Snippet;
    class?: string;
  }

  let { tone = 'info', title, role, actions, children, class: className }: Props = $props();

  const icons = {
    info: Info,
    success: CircleCheck,
    warning: TriangleAlert,
    destructive: CircleAlert,
  };
  const Icon = $derived(icons[tone]);
  const liveRole = $derived(
    role === 'none'
      ? undefined
      : (role ?? (tone === 'info' || tone === 'success' ? 'status' : 'alert')),
  );
</script>

<div
  role={liveRole}
  data-tone={tone}
  class={cn(
    'flex gap-3 rounded-xl border px-4 py-3 text-sm',
    tone === 'info' && 'border-info/25 bg-info-soft text-info-soft-foreground',
    tone === 'success' && 'border-success/25 bg-success-soft text-success-soft-foreground',
    tone === 'warning' && 'border-warning/40 bg-warning-soft text-warning-soft-foreground',
    tone === 'destructive' &&
      'border-destructive/25 bg-destructive-soft text-destructive-soft-foreground',
    className,
  )}
>
  <Icon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
  <div class="flex min-w-0 flex-1 flex-col gap-1">
    {#if title}<p class="leading-5 font-medium">{title}</p>{/if}
    {#if children}
      <div class="leading-5 text-pretty [&_a]:font-medium [&_a]:underline [&_a]:underline-offset-2">
        {@render children()}
      </div>
    {/if}
    {#if actions}<div class="mt-1 flex flex-wrap gap-2">{@render actions()}</div>{/if}
  </div>
</div>
