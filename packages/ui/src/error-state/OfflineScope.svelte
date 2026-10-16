<script lang="ts">
  import type { Snippet } from 'svelte';
  import { setOfflineView } from './offline-context';

  /**
   * Marks everything inside as offline (`setOfflineView`), for stories and
   * for any surface rendered outside the app shell that still wants the
   * calm offline states. `active` may change; the children follow it.
   */
  let { active = true, children }: { active?: boolean; children: Snippet } = $props();
  setOfflineView({
    get active() {
      return active;
    },
  });
</script>

{@render children()}
