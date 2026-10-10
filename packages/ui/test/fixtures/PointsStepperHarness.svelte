<script lang="ts">
  import { Field, PointsStepper } from '../../src';

  let { initial = 500, max = 1250 }: { initial?: number; max?: number } = $props();
  // svelte-ignore state_referenced_locally
  let points = $state(initial);
</script>

<main>
  <h1>Redeem</h1>
  <Field.Root>
    <Field.Label>Points to redeem</Field.Label>
    <PointsStepper
      value={points}
      min={100}
      {max}
      step={50}
      onValueChange={(v) => (points = v)}
    />
  </Field.Root>
  <PointsStepper value={0} max={0} label="Spare points" disabled />
  <p data-testid="points">{points}</p>
</main>
