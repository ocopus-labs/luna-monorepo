<script lang="ts">
  import { Button, DropdownMenu } from '../../src';

  let { onChange = () => {} }: { onChange?: (value: string) => void } = $props();
  let value = $state('priya');
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}<Button variant="outline" {...props}>Salesperson</Button>{/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content>
    <DropdownMenu.RadioGroup
      {value}
      onValueChange={(v) => {
        value = v;
        onChange(v);
      }}
    >
      <DropdownMenu.GroupHeading>Salesperson</DropdownMenu.GroupHeading>
      <DropdownMenu.RadioItem value="">No salesperson</DropdownMenu.RadioItem>
      <DropdownMenu.RadioItem value="priya">Priya</DropdownMenu.RadioItem>
      <DropdownMenu.RadioItem value="arun">Arun</DropdownMenu.RadioItem>
    </DropdownMenu.RadioGroup>
  </DropdownMenu.Content>
</DropdownMenu.Root>
