<script lang="ts">
  import { ErrorState } from '@ocopus/ui';

  /**
   * A section whose load failed (SET-FR-02): the error with Retry and no
   * form, so nothing can be saved over the real values.
   */
  interface Props {
    what: string;
    message: string;
    onRetry: () => void;
    retrying?: boolean;
  }

  let { what, message, onRetry, retrying = false }: Props = $props();
</script>

<div data-testid="section-error">
  <ErrorState
    level={3}
    title="Couldn't load {what}"
    message="{message} Saving is off until it loads."
    {onRetry}
    {retrying}
    class="items-start text-left"
  />
</div>
