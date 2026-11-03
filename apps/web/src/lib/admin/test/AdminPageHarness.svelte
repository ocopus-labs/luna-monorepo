<script lang="ts">
  import { QueryClientProvider } from '@ocopus/client-core/svelte';
  import type { createQueryClient } from '@ocopus/client-core';
  import type { Component } from 'svelte';
  import AdminLayout from '../../../routes/(protected)/admin/+layout.svelte';

  /** Tests only: an admin page inside the admin layout and a QueryClientProvider. */
  let {
    client,
    page: Page,
  }: {
    client: ReturnType<typeof createQueryClient>;
    page: Component<Record<string, unknown>>;
  } = $props();

  const data = {
    user: { id: 'u-admin', name: 'Asha Admin', email: 'asha@example.test', role: 'super_admin' },
    maintenance: null,
    twoFactorBlocked: false,
  };
</script>

<QueryClientProvider {client}>
  <AdminLayout data={data as never} params={{}}><Page /></AdminLayout>
</QueryClientProvider>
