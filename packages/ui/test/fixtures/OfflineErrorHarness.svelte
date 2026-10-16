<script lang="ts">
  import { ErrorState, setOfflineView } from '../../src';

  let {
    active = true,
    onRetry = () => {},
    ignoreOffline = false,
  }: { active?: boolean; onRetry?: () => void; ignoreOffline?: boolean } = $props();

  // A getter, as the app's shell passes its live offline state.
  setOfflineView({
    get active() {
      return active;
    },
  });
</script>

<ErrorState
  title="Couldn't load orders"
  message="Can't reach the server. Check your connection and try again."
  {onRetry}
  {ignoreOffline}
/>
