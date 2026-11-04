<script lang="ts">
  import { Alert, Button, Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { SuggestionState } from './product-suggestion';

  /**
   * Scan product suggestion, above the item form: looking up the scanned
   * barcode, what was suggested (and from where) with Clear, or that
   * nothing was found. Nothing here saves anything.
   */
  interface Props {
    status: SuggestionState;
    onClear?: () => void;
    disabled?: boolean;
  }

  let { status, onClear, disabled = false }: Props = $props();
</script>

{#if status.kind === 'loading'}
  <div
    class="flex items-center gap-3 rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground"
    role="status"
    data-suggestion="loading"
  >
    <Spinner label={null} />
    <span>{m.catalog_suggest_looking()}</span>
  </div>
{:else if status.kind === 'found'}
  <div data-suggestion="found">
    <Alert tone="info" title={m.catalog_suggest_found_title({ source: status.source })}>
      {m.catalog_suggest_found_body()}
      {#snippet actions()}
        <Button variant="outline" size="sm" {disabled} onclick={() => onClear?.()}
          >{m.catalog_suggest_clear()}</Button
        >
      {/snippet}
    </Alert>
  </div>
{:else if status.kind === 'none' || status.kind === 'failed'}
  <p class="text-sm text-muted-foreground" role="status" data-suggestion={status.kind}>
    {status.kind === 'none' ? m.catalog_suggest_none() : m.catalog_suggest_failed()}
  </p>
{/if}
