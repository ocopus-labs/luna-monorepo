<script lang="ts">
  import { Button } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { storePath } from '$lib/guest-host';

  /**
   * The way out of a guest "not found" page (QA-8 P3-6): back to the guest's
   * places and orders (the hub), so a wrong link never ends the visit.
   */
</script>

<Button variant="outline" class="rounded-full" href={storePath('/hub')} data-testid="not-found-hub"
  >{m.store_not_found_to_hub()}</Button
>
