<script lang="ts">
  import {
    moveMigratedPlan,
    toPresentedError,
    type AccountBillingRow,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Button, Dialog, Field, RadioGroup, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * "Move this plan to…" (platform-admin §3.2, pa21): once, before the comp
   * period ends, the paid plan from the migration can move to another of the
   * owner's businesses; the business it leaves goes on the comp plan.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    planName: string;
    primaryBusinessId: string;
    businesses: readonly AccountBillingRow[];
    onMoved: () => void;
  }

  let {
    open = $bindable(false),
    client,
    planName,
    primaryBusinessId,
    businesses,
    onMoved,
  }: Props = $props();

  const options = $derived(
    businesses
      .filter((b) => b.businessId !== primaryBusinessId && b.source === 'comp')
      .map((b) => ({ value: b.businessId, label: b.name })),
  );
  const primaryName = $derived(
    businesses.find((b) => b.businessId === primaryBusinessId)?.name ??
      m.billing_move_this_business(),
  );

  let choice = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function move() {
    if (!choice) {
      error = m.billing_move_choose_error();
      return;
    }
    busy = true;
    error = null;
    try {
      await moveMigratedPlan(client, choice);
      const name = options.find((o) => o.value === choice)?.label ?? m.billing_move_that_business();
      toast.success(m.billing_move_done({ plan: planName, business: name }), {
        description: m.billing_move_done_desc({ primary: primaryName, plan: planName }),
      });
      open = false;
      onMoved();
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open onOpenChange={(next) => next && ((error = null), (choice = ''))}>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>{m.billing_move_title({ plan: planName })}</Dialog.Title>
      <Dialog.Description>
        {m.billing_move_desc({ primary: primaryName, plan: planName })}
      </Dialog.Description>
    </Dialog.Header>
    {#if options.length === 0}
      <p class="text-sm text-muted-foreground">{m.billing_move_none()}</p>
    {:else}
      <Field.Root>
        <Field.Label>{m.billing_move_business()}</Field.Label>
        <RadioGroup {options} bind:value={choice} variant="card" />
      </Field.Root>
    {/if}
    <FormAlert message={error} />
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
      <Button loading={busy} disabled={options.length === 0} onclick={move}
        >{m.billing_move_submit()}</Button
      >
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
