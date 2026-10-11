<script lang="ts">
  import { page } from '$app/state';
  import ThreadView from '$lib/assistant/ThreadView.svelte';

  const sessionId = $derived(page.params.sessionId ?? '');
</script>

{#key sessionId}
  <ThreadView {sessionId} />
{/key}
