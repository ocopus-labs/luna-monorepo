<script lang="ts">
  import { m } from '@ocopus/i18n/messages';

  let { label }: { label?: string } = $props();
</script>

<div class="flex items-center gap-3 text-xs text-muted-foreground" role="separator">
  <span class="h-px flex-1 bg-border"></span>
  <span>{label ?? m.auth_or()}</span>
  <span class="h-px flex-1 bg-border"></span>
</div>
