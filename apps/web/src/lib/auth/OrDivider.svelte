<script lang="ts">
  let { label = 'or' }: { label?: string } = $props();
</script>

<div class="flex items-center gap-3 text-xs text-muted-foreground" role="separator">
  <span class="h-px flex-1 bg-border"></span>
  <span>{label}</span>
  <span class="h-px flex-1 bg-border"></span>
</div>
