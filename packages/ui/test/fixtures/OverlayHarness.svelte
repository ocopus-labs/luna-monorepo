<script lang="ts">
  import Bell from '@lucide/svelte/icons/bell';
  import { Button, Dialog, DropdownMenu, IconButton, Sheet, Tooltip } from '../../src';

  let { onSelect = () => {} }: { onSelect?: (value: string) => void } = $props();
  let dialogOpen = $state(false);
  let sheetOpen = $state(false);
</script>

<Dialog.Root bind:open={dialogOpen}>
  <Dialog.Trigger>
    {#snippet child({ props })}<Button {...props}>Open dialog</Button>{/snippet}
  </Dialog.Trigger>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>Delete item</Dialog.Title>
      <Dialog.Description>This can't be undone.</Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Dialog.Close>
        {#snippet child({ props })}<Button variant="outline" {...props}>Cancel</Button>{/snippet}
      </Dialog.Close>
      <Button variant="destructive">Delete</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Sheet.Root bind:open={sheetOpen}>
  <Sheet.Trigger>
    {#snippet child({ props })}<Button {...props}>Open sheet</Button>{/snippet}
  </Sheet.Trigger>
  <Sheet.Content side="bottom">
    <Sheet.Title>Menu</Sheet.Title>
    <Sheet.Description>All sections</Sheet.Description>
  </Sheet.Content>
</Sheet.Root>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}<Button variant="outline" {...props}>Account</Button>{/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content>
    <DropdownMenu.Group>
      <DropdownMenu.GroupHeading>Signed in</DropdownMenu.GroupHeading>
      <DropdownMenu.Item onSelect={() => onSelect('settings')}>Settings</DropdownMenu.Item>
    </DropdownMenu.Group>
    <DropdownMenu.Separator />
    <DropdownMenu.Item variant="destructive" onSelect={() => onSelect('sign-out')}>
      Sign out
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>

<Tooltip content="Notifications">
  {#snippet trigger(props)}<IconButton {...props} label="Notifications" icon={Bell} />{/snippet}
</Tooltip>
