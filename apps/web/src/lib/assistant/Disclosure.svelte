<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { ASSISTANT_DISCLOSURE_IS_DRAFT, assistantDisclosure } from '@ocopus/domain/browser';
  import { Button, Checkbox, Field } from '@ocopus/ui';

  /**
   * The first-use data disclosure (assistant brief §5.5, PRD 15 AI-FR-28):
   * inline above the composer, never a modal. The copy names the providers
   * from `/status` and is the same text Assistant usage and Features show.
   * It is a DRAFT pending legal review (D10), and says so.
   */
  interface Props {
    providerLabels: string[];
    /** Read-only (Assistant usage, Features): no checkbox, no button. */
    readonly?: boolean;
    acknowledgedOn?: string | null;
    saving?: boolean;
    failed?: boolean;
    onAcknowledge?: () => void;
  }

  let {
    providerLabels,
    readonly = false,
    acknowledgedOn = null,
    saving = false,
    failed = false,
    onAcknowledge,
  }: Props = $props();

  const copy = $derived(assistantDisclosure(providerLabels));
  let understood = $state(false);
</script>

<section
  aria-labelledby="assistant-disclosure-title"
  class="flex flex-col gap-3 border-t pt-4"
  data-testid="assistant-disclosure"
>
  <div class="flex flex-col gap-1">
    <h2 id="assistant-disclosure-title" class="text-base font-semibold text-foreground">
      {copy.heading}
    </h2>
    {#if ASSISTANT_DISCLOSURE_IS_DRAFT}
      <p class="text-xs text-muted-foreground">{m.ai_u4_x_draft_notice()}</p>
    {/if}
  </div>
  {#each copy.body as paragraph, i (i)}
    <p class="max-w-[68ch] text-sm leading-6 text-pretty text-foreground">{paragraph}</p>
  {/each}
  {#if readonly}
    {#if acknowledgedOn}
      <p class="text-sm text-muted-foreground">{m.ai_u4_x_acknowledged_on({ date: acknowledgedOn })}</p>
    {/if}
  {:else}
    <div class="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
      <Field.Root orientation="horizontal">
        <Checkbox bind:checked={understood} disabled={saving} />
        <Field.Label>{copy.checkbox}</Field.Label>
      </Field.Root>
      <Button
        variant="secondary"
        disabled={!understood}
        loading={saving}
        onclick={() => onAcknowledge?.()}
      >
        {copy.action}
      </Button>
    </div>
    {#if failed}
      <p class="text-sm text-destructive" role="alert">{m.ai_u4_x_save_failed()}</p>
    {/if}
  {/if}
</section>
