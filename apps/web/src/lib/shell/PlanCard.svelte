<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import type { PlanNotice } from '$lib/tenant/shell-data';

  // Sidebar plan card (FND-FR-116): only when the plan needs attention.
  let { notice }: { notice: PlanNotice } = $props();
</script>

<a
  href="/dashboard/billing"
  class="flex gap-3 rounded-xl border p-3 text-sm transition-colors hover:bg-sidebar-accent focus-visible:outline-2 focus-visible:outline-ring {notice.tone ===
  'destructive'
    ? 'border-destructive/40 bg-destructive-soft text-destructive-soft-foreground'
    : 'border-warning/50 bg-warning-soft text-warning-soft-foreground'}"
>
  <Icon name="warning" class="mt-0.5 size-4 shrink-0" />
  <span class="flex flex-col gap-0.5" data-rail-text>
    <span class="font-semibold">{notice.title}</span>
    <span>{notice.body}</span>
    <span class="font-medium underline underline-offset-4">Manage billing</span>
  </span>
</a>
