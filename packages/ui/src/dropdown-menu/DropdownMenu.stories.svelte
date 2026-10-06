<script module lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { DropdownMenu } from './index';
  import Button from '../button/Button.svelte';

  const { Story } = defineMeta({ title: 'Overlays/DropdownMenu', tags: ['autodocs'] });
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
