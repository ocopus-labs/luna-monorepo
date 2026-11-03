<script lang="ts">
  import PlanEditor from '$lib/admin/PlanEditor.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /** pa09 Plan editor, a new plan (UI-4g Settings form). Asks for a code (it sets a price). */
  const env = publicEnv();
  const client = browserStaffClient();
</script>

<svelte:head><title>New plan · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-8">
  <PlanEditor {client} plan={null} />
</div>
