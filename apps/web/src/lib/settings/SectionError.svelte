<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { ErrorState } from '@ocopus/ui';

  /**
   * A section whose load failed (SET-FR-02): the error with Retry and no
   * form, so nothing can be saved over the real values.
   */
  interface Props {
    /** A translated noun ("the business details"), placed into a sentence. */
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
    title={m.settings_section_error_title({ what })}
    message={m.settings_section_error_body({ message })}
    {onRetry}
    {retrying}
    class="items-start text-left"
  />
</div>
