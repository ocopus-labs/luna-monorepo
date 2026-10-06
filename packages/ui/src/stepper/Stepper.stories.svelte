<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Alert from '../alert/Alert.svelte';
  import Progress from '../progress/Progress.svelte';
  import Stepper from './Stepper.svelte';

  const { Story } = defineMeta({
    title: 'Navigation/Stepper, Progress, Alert',
    tags: ['autodocs'],
  });
  const steps = [
    { id: 'essentials', label: 'Essentials', state: 'done' as const, summary: 'Cafe in Bengaluru' },
    { id: 'features', label: 'Features', state: 'done' as const, summary: '3 extras on' },
    { id: 'catalog', label: 'Menu', state: 'done' as const, summary: '18 items in 5 categories' },
    { id: 'tables', label: 'Tables', state: 'skipped' as const },
    { id: 'payment', label: 'Payments & tax', state: 'current' as const },
    { id: 'launch', label: 'Review & launch', state: 'upcoming' as const },
  ];
</script>

<Story name="Wizard nav">
  {#snippet template()}
    <div class="flex max-w-xs flex-col gap-4">
      <div class="flex flex-col gap-2">
        <p class="text-sm font-medium">3 of 6 steps done</p>
        <Progress value={3} max={6} label="Setup progress" valueText="3 of 6 steps done" />
      </div>
      <Stepper {steps} label="Setup steps" onSelect={() => {}} />
    </div>
  {/snippet}
</Story>

<Story name="Alerts">
  {#snippet template()}
    <div class="flex max-w-md flex-col gap-3">
      <Alert tone="info">Your session expired. Sign in again to continue.</Alert>
      <Alert tone="success">Email verified. Sign in to continue.</Alert>
      <Alert tone="warning" title="Location limit reached">
        Your plan allows 1 business. Upgrade to add another.
      </Alert>
      <Alert tone="destructive">That code has expired. Send a new one.</Alert>
    </div>
  {/snippet}
</Story>
