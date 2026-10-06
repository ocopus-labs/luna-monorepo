<script lang="ts">
  import { cn } from '@ocopus/ui';

  /** Placeholder wordmark until the brand is chosen (MONOREPO-PLAN §3). */
  let { name, class: className }: { name: string; class?: string } = $props();
</script>

<span class={cn('inline-flex items-center gap-2 font-semibold text-foreground', className)}>
  <span
    class="flex size-8 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground"
    aria-hidden="true">{name.charAt(0)}</span
  >
  <span class="text-lg tracking-tight">{name}</span>
</span>
