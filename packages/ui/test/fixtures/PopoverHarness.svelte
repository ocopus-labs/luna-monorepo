<script lang="ts">
  import { Button, Field, Input, Popover } from '../../src';

  let value = $state('');
</script>

<Popover.Root>
  <Popover.Trigger>
    {#snippet child({ props })}<Button {...props} variant="outline">Price range</Button>{/snippet}
  </Popover.Trigger>
  <Popover.Content aria-label="Filter by price">
    <Field.Root>
      <Field.Label>Min</Field.Label>
      <Input bind:value />
    </Field.Root>
  </Popover.Content>
</Popover.Root>
<output data-testid="value">{value}</output>
