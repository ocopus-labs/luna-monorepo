<script lang="ts">
  import Section from '../../src/page/Section.svelte';

  interface Props {
    loading?: boolean;
    error?: { message: string; onRetry?: () => void } | null;
  }
  let { loading = false, error = null }: Props = $props();
</script>

<Section
  title="By outlet"
  count={9}
  description="Open purchasing at each outlet."
  {loading}
  {error}
>
  <p>Rows here</p>
  {#snippet footnote()}Nothing open at 6 outlets{/snippet}
</Section>
