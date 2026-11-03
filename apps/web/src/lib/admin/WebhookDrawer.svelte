<script lang="ts">
  import {
    adminConsoleKeys,
    fetchAdminWebhook,
    formatDateTime,
    retryAdminWebhook,
    toPresentedError,
    webhookRetryable,
    webhookStatus,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    CopyButton,
    ErrorState,
    FactList,
    Icon,
    Sheet,
    Skeleton,
    toast,
    type Fact,
  } from '@ocopus/ui';
  import { providerLabel, webhookEventLabel } from './webhook-words';
  import { subscriptionStatusLabel } from './format';

  /**
   * pa14 Webhook detail: what arrived, how often it ran, why it failed, the
   * linked subscription, and the payload with customer contact, card and tax
   * details redacted by the server. Retry re-runs the handler from the
   * stored payload (not a status flip) and is audited.
   */
  interface Props {
    open: boolean;
    id: string | null;
    client: PolicyClient;
  }

  let { open = $bindable(false), id, client }: Props = $props();
  const queryClient = useQueryClient();

  const detail = createQuery(() => ({
    queryKey: adminConsoleKeys.webhook(id ?? ''),
    queryFn: () => fetchAdminWebhook(client, id!),
    enabled: open && !!id,
    staleTime: 0,
  }));
  const section = sectionState(
    () => detail,
    () => ({ isEmpty: () => false }),
  );

  let retrying = $state(false);
  async function retry() {
    if (!id) return;
    retrying = true;
    try {
      const status = await retryAdminWebhook(client, id);
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      const view = status ? webhookStatus(status) : null;
      if (status === 'processed' || status === 'ignored' || status === 'stale') {
        toast.success('Handler ran', {
          description: view ? `Now ${view.label.toLowerCase()}.` : undefined,
        });
      } else {
        toast.error('It failed again', {
          description: view ? `Now ${view.label.toLowerCase()}.` : undefined,
        });
      }
    } catch (error) {
      toast.error('Couldn’t retry', { description: toPresentedError(error).message });
    } finally {
      retrying = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="w-[min(40rem,100%-2rem)] gap-6 p-6">
    {#if section.current.status === 'loading'}
      <div class="flex flex-col gap-4" aria-busy="true" aria-label="Loading the event">
        <Skeleton class="h-6 w-56" /><Skeleton class="h-4 w-40" /><Skeleton class="h-64 w-full" />
      </div>
    {:else if section.current.status === 'error'}
      <Sheet.Header class="pr-12"><Sheet.Title>Webhook event</Sheet.Title></Sheet.Header>
      <ErrorState
        level={3}
        title="Couldn’t load this event"
        message={section.current.error.message}
        onRetry={() => detail.refetch()}
        retrying={detail.isFetching}
        class="items-start text-left"
      />
    {:else if detail.data}
      {@const e = detail.data}
      {@const status = webhookStatus(e.status)}
      {@const facts = [
        {
          id: 'status',
          label: 'Status',
          value: status.label,
          tone:
            e.status === 'failed'
              ? 'destructive'
              : e.status === 'needs_attention'
                ? 'warning'
                : 'default',
          sub: `${e.attempts} ${e.attempts === 1 ? 'run' : 'runs'}`,
        },
        {
          id: 'received',
          label: 'Received',
          value: formatDateTime(e.createdAt),
          sub: providerLabel(e.provider),
        },
      ] satisfies Fact[]}
      <Sheet.Header class="pr-12">
        <Sheet.Title>{webhookEventLabel(e.eventType)}</Sheet.Title>
        <Sheet.Description>{providerLabel(e.provider)}</Sheet.Description>
      </Sheet.Header>
      <p class="-mt-3 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
        <span class="shrink-0">Provider event id</span>
        <span class="min-w-0 truncate font-mono">{e.eventId}</span>
        <CopyButton value={e.eventId} variant="ghost" aria-label="Copy the provider event id" />
      </p>

      <FactList label="Webhook event" {facts} />
      {#if e.businessId ?? e.restaurantId ?? e.subscription}
        <p class="flex flex-wrap gap-x-4 text-sm">
          {#if e.businessId ?? e.restaurantId}<a
              href="/admin/businesses/{e.businessId ?? e.restaurantId}"
              class="inline-flex min-h-10 items-center hover:underline"
              >{e.businessName ?? 'The business'}</a
            >{/if}
          {#if e.subscription}<a
              href="/admin/subscriptions?open={e.subscription.id}"
              class="inline-flex min-h-10 items-center hover:underline"
              >{e.subscription.plan.displayName} subscription · {subscriptionStatusLabel(
                e.subscription.status,
              ).toLowerCase()}</a
            >{/if}
        </p>
      {/if}

      {#if e.errorMessage}
        <div class="flex flex-col gap-1">
          <h3 class="text-sm font-semibold">Why</h3>
          <p class="text-sm break-words text-destructive">{e.errorMessage}</p>
        </div>
      {/if}

      {#if webhookRetryable(e.status)}
        <div class="flex items-center justify-between gap-3 border-y py-3">
          <p class="text-sm text-muted-foreground">
            Retry runs the handler again from the stored payload, in the same claim as a delivery.
          </p>
          <Button variant="outline" loading={retrying} onclick={retry}
            ><Icon name="refresh" size={16} /> Retry</Button
          >
        </div>
      {/if}

      <section aria-labelledby="payload" class="flex min-h-0 flex-col gap-2">
        <h3 id="payload" class="text-sm font-semibold">Payload</h3>
        <p class="text-xs text-muted-foreground">
          Customer contact, card, address and tax details are redacted.
        </p>
        <pre
          class="max-h-[28rem] overflow-auto rounded-xl bg-muted p-4 font-mono text-xs leading-5 break-all whitespace-pre-wrap text-foreground">{JSON.stringify(
            e.payload,
            null,
            2,
          )}</pre>
      </section>
    {/if}
  </Sheet.Content>
</Sheet.Root>
