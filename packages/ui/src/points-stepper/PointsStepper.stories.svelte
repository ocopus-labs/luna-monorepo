<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Field } from '../field';
  import PointsStepper from './PointsStepper.svelte';

  const { Story } = defineMeta({ title: 'Fields/PointsStepper', tags: ['autodocs'] });
</script>

<script lang="ts">
  let points = $state(500);
</script>

<Story name="Redeem on the bill (touch)">
  {#snippet template()}
    <div class="flex max-w-sm flex-col gap-2">
      <Field.Root>
        <Field.Label>Points to redeem</Field.Label>
        <PointsStepper
          value={points}
          min={100}
          max={1250}
          step={50}
          class="w-full"
          onValueChange={(v) => (points = v)}
        />
        <Field.Description>{points} pts = ₹{(points / 10).toFixed(2)}</Field.Description>
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="Nothing to redeem (disabled)">
  {#snippet template()}
    <PointsStepper value={0} max={0} label="Points" disabled />
  {/snippet}
</Story>
