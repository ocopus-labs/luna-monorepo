<script lang="ts">
  import { Field, SegmentedControl } from '../../src';

  let { error = '' }: { error?: string } = $props();
  let mode = $state('test');
</script>

<Field.Root invalid={!!error}>
  <Field.Label>Mode</Field.Label>
  <SegmentedControl
    options={[
      { value: 'test', label: 'Test' },
      { value: 'live', label: 'Live' },
    ]}
    bind:value={mode}
  />
  <Field.Description>Test keys take no real money.</Field.Description>
  <Field.Error message={error} />
</Field.Root>
