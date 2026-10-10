<script lang="ts">
  import {
    moveMigratedPlan,
    toPresentedError,
    type AccountBillingRow,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { Button, Dialog, Field, RadioGroup, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';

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
    businesses.find((b) => b.businessId === primaryBusinessId)?.name ?? 'this business',
  );

  let choice = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function move() {
    if (!choice) {
      error = 'Choose the business that should keep the plan.';
      return;
    }
    busy = true;
    error = null;
    try {
      await moveMigratedPlan(client, choice);
      const name = options.find((o) => o.value === choice)?.label ?? 'that business';
      toast.success(`${planName} moved to ${name}`, {
        description: `${primaryName} stays on ${planName} for free until the comp period ends.`,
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
      <Dialog.Title>Move {planName} to another business</Dialog.Title>
      <Dialog.Description>
        The plan and its billing move to the business you choose. {primaryName} then stays on
        {planName} for free until the comp period ends. You can do this once.
      </Dialog.Description>
    </Dialog.Header>
    {#if options.length === 0}
      <p class="text-sm text-muted-foreground">None of your other businesses can take the plan.</p>
    {:else}
      <Field.Root>
        <Field.Label>Business</Field.Label>
        <RadioGroup {options} bind:value={choice} variant="card" />
      </Field.Root>
    {/if}
    <FormAlert message={error} />
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
      <Button loading={busy} disabled={options.length === 0} onclick={move}>Move the plan</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
