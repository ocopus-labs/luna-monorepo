<script lang="ts">
  import Ban from '@lucide/svelte/icons/ban';
  import Lock from '@lucide/svelte/icons/lock';
  import Trash from '@lucide/svelte/icons/trash-2';
  import type { ContextFailure } from '@ocopus/client-core';
  import { Button } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import StatusScreen from './StatusScreen.svelte';

  /** One screen per business-context outcome (PRD 00 §3.2, FND-FR-07). */
  interface Props {
    outcome: Exclude<ContextFailure, 'retryable'>;
    message?: string | null;
    businessName?: string;
    /** Platform super admin: they open businesses through impersonation. */
    superAdmin?: boolean;
  }

  let { outcome, message, businessName, superAdmin = false }: Props = $props();
  const support = publicEnv().PUBLIC_SUPPORT_EMAIL;
</script>

{#if outcome === 'suspended'}
  <StatusScreen
    icon={Ban}
    title="{businessName ?? 'This business'} is suspended"
    message={message ?? 'Contact support to restore access.'}
  >
    {#if support}
      <p class="text-sm text-muted-foreground">
        Support: <a class="font-medium text-primary underline" href="mailto:{support}">{support}</a>
      </p>
    {/if}
    {#snippet actions()}<Button href="/dashboard" variant="outline">All businesses</Button
      >{/snippet}
  </StatusScreen>
{:else if outcome === 'deleted'}
  <StatusScreen
    icon={Trash}
    title="{businessName ?? 'This business'} was deleted"
    message="It is no longer available."
  >
    {#snippet actions()}<Button href="/dashboard">All businesses</Button>{/snippet}
  </StatusScreen>
{:else if superAdmin}
  <StatusScreen
    icon={Lock}
    title="Admins open businesses through impersonation"
    message="Start an impersonation from the admin console to see this business as its staff do."
  >
    {#snippet actions()}<Button href="/admin/businesses">Admin console</Button>{/snippet}
  </StatusScreen>
{:else}
  <StatusScreen
    icon={Lock}
    title="You don't have access to this business"
    message="Ask an owner of the business to invite you."
  >
    {#snippet actions()}<Button href="/dashboard">All businesses</Button>{/snippet}
  </StatusScreen>
{/if}
