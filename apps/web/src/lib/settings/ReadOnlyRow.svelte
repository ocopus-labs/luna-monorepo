<script lang="ts">
  import { m } from '@ocopus/i18n/messages';

  /**
   * A value shown to someone who can read but not change it (SET-FR-03):
   * plain text in the field's place, not a disabled input.
   */
  interface Props {
    label: string;
    value: string | null | undefined;
    hint?: string;
    /** The value's own language (a language name, WCAG 3.1.2). */
    valueLang?: string;
  }

  let { label, value, hint, valueLang }: Props = $props();
</script>

<div class="flex flex-col gap-1 py-1">
  <span class="text-sm font-medium text-foreground">{label}</span>
  <span
    lang={value ? valueLang : undefined}
    class="text-sm leading-6 text-pretty {value ? 'text-foreground' : 'text-muted-foreground'}"
    >{value || m.settings_not_set()}</span
  >
  {#if hint}<span class="text-xs text-muted-foreground">{hint}</span>{/if}
</div>
