<script module lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { DropdownMenu } from './index';
  import Button from '../button/Button.svelte';

  const { Story } = defineMeta({ title: 'Overlays/DropdownMenu', tags: ['autodocs'] });
</script>

<script lang="ts">
  let seller = $state('');
</script>

<Story name="Account menu">
  {#snippet template()}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}<Button variant="outline" {...props}>Priya Sharma</Button
          >{/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start">
        <DropdownMenu.Group>
          <DropdownMenu.GroupHeading>priya@example.in</DropdownMenu.GroupHeading>
          <DropdownMenu.Item><Icon name="settings" /> Account settings</DropdownMenu.Item>
        </DropdownMenu.Group>
        <DropdownMenu.Separator />
        <DropdownMenu.Item variant="destructive"><Icon name="logout" /> Sign out</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/snippet}
</Story>

<Story name="Single choice (radio items)">
  {#snippet template()}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}<Button variant="outline" {...props}
            >{seller || 'Salesperson'}</Button
          >{/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start">
        <DropdownMenu.RadioGroup bind:value={seller}>
          <DropdownMenu.GroupHeading>Salesperson</DropdownMenu.GroupHeading>
          <DropdownMenu.RadioItem value="">No salesperson</DropdownMenu.RadioItem>
          <DropdownMenu.RadioItem value="Priya">Priya</DropdownMenu.RadioItem>
          <DropdownMenu.RadioItem value="Arun">Arun</DropdownMenu.RadioItem>
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/snippet}
</Story>
