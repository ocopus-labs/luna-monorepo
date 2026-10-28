<script lang="ts">
  import { Icon, PageHeader } from '@ocopus/ui';
  import PlanEditor from '$lib/admin/PlanEditor.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /** pa09 Plan editor, a new plan. Asks for a code (it sets a price). */
  const env = publicEnv();
  const client = browserStaffClient();
</script>

<svelte:head><title>New plan · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <a
    href="/admin/plans"
    class="mb-4 inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    ><Icon name="arrow-left" size={16} /> Plans</a
  >
  <PageHeader
    class="pb-8 sm:pb-10"
    title="New plan"
    description="A plan is billed per business. It needs a Dodo subscription product at the same price before owners can buy it."
  />
  <PlanEditor {client} plan={null} />
</div>
