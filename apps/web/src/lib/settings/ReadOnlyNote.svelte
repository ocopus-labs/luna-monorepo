<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { readOnlyNoteText } from './access';

  /** "Only owners can change this." under a read-only section (SET-FR-03). */
  interface Props {
    text: string;
  }

  let { text }: Props = $props();
</script>

<p class="flex items-center gap-2 text-sm text-muted-foreground" data-testid="read-only-note">
  <Icon name="lock" size={16} />
  {readOnlyNoteText(text)}
</p>
