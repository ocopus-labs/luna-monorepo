<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
    icon="forbidden"
    title={businessName
      ? m.shell_context_suspended({ name: businessName })
      : m.shell_context_suspended_unnamed()}
    message={message ?? m.shell_context_suspended_body()}
  >
    {#if support}
      <p class="text-sm text-muted-foreground">
        {m.shell_context_support()}
        <a class="font-medium text-primary underline" href="mailto:{support}">{support}</a>
      </p>
    {/if}
    {#snippet actions()}<Button href="/dashboard" variant="outline"
        >{m.shell_all_businesses()}</Button
      >{/snippet}
  </StatusScreen>
{:else if outcome === 'deleted'}
  <StatusScreen
    icon="trash"
    title={businessName
      ? m.shell_context_deleted({ name: businessName })
      : m.shell_context_deleted_unnamed()}
    message={m.shell_context_deleted_body()}
  >
    {#snippet actions()}<Button href="/dashboard">{m.shell_all_businesses()}</Button>{/snippet}
  </StatusScreen>
{:else if superAdmin}
  <!-- Platform admins: English only (i18n decision D3). -->
  <!-- i18n-ignore-start -->
  <StatusScreen
    icon="lock"
    title="Admins open businesses through impersonation"
    message="Start an impersonation from the admin console to see this business as its staff do."
  >
    {#snippet actions()}<Button href="/admin/businesses">Admin console</Button>{/snippet}
  </StatusScreen>
  <!-- i18n-ignore-end -->
{:else}
  <StatusScreen
    icon="lock"
    title={m.shell_context_no_access()}
    message={m.shell_context_no_access_body()}
  >
    {#snippet actions()}<Button href="/dashboard">{m.shell_all_businesses()}</Button>{/snippet}
  </StatusScreen>
{/if}
