<script lang="ts">
  import StoreHome from '$lib/store/StoreHome.svelte';
  import type { PageData } from './$types';

  /** `/<slug>/home` (plan §4.3): the business home, whatever `/<slug>` opens. */
  let { data }: { data: PageData } = $props();
</script>

<StoreHome featured={data.featured} dismissedAnnouncement={data.dismissedAnnouncement ?? null} canonical={false} />
