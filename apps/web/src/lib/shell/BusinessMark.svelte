<script lang="ts">
  /**
   * The business's own mark: its logo when it has one, otherwise its initial
   * on the business palette. The tenant shell shows this, not the product
   * wordmark, so a business sees its own brand.
   */
  interface Props {
    name: string;
    logo?: string | null;
    size?: 'sm' | 'md';
  }

  let { name, logo = null, size = 'md' }: Props = $props();
  let failed = $state(false);
  const box = $derived(size === 'sm' ? 'size-8' : 'size-9');
</script>

{#if logo && !failed}
  <img
    src={logo}
    alt=""
    aria-hidden="true"
    class="{box} shrink-0 rounded-lg border border-sidebar-border bg-background object-cover"
    onerror={() => (failed = true)}
  />
{:else}
  <span
    class="{box} flex shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground"
    aria-hidden="true">{name.charAt(0).toUpperCase()}</span
  >
{/if}
