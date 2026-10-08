<script lang="ts">
  /**
   * A value shown to someone who can read but not change it (SET-FR-03):
   * plain text in the field's place, not a disabled input.
   */
  interface Props {
    label: string;
    value: string | null | undefined;
    hint?: string;
  }

  let { label, value, hint }: Props = $props();
</script>

<div class="flex flex-col gap-1 py-1">
  <span class="text-sm font-medium text-foreground">{label}</span>
  <span class="text-sm leading-6 text-pretty {value ? 'text-foreground' : 'text-muted-foreground'}"
    >{value || 'Not set'}</span
  >
  {#if hint}<span class="text-xs text-muted-foreground">{hint}</span>{/if}
</div>
