<script lang="ts">
  import { cn } from '@ocopus/ui';

  /**
   * The one placeholder wordmark (MONOREPO-PLAN §3: the product name is
   * pending). The name comes from `PUBLIC_APP_NAME`; swapping the brand means
   * changing this component and that variable, nothing else.
   */
  let { name, class: className }: { name: string; class?: string } = $props();
</script>

<span class={cn('inline-flex items-center gap-2.5 text-foreground', className)}>
  <svg viewBox="0 0 24 24" class="size-7 shrink-0" aria-hidden="true">
    <rect width="24" height="24" rx="7" class="fill-primary" />
    <circle
      cx="12"
      cy="12"
      r="5.25"
      class="fill-none stroke-primary-foreground"
      stroke-width="2.5"
    />
  </svg>
  <span class="text-[1.0625rem] leading-none font-semibold tracking-tight" data-rail-text
    >{name}</span
  >
</span>
