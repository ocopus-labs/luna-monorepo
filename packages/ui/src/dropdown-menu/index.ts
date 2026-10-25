import { DropdownMenu as MenuPrimitive } from 'bits-ui';
import Content from './DropdownMenuContent.svelte';
import Item from './DropdownMenuItem.svelte';
import Separator from './DropdownMenuSeparator.svelte';
import GroupHeading from './DropdownMenuGroupHeading.svelte';
import CheckboxItem from './DropdownMenuCheckboxItem.svelte';
import RadioItem from './DropdownMenuRadioItem.svelte';

/** Action menu on Bits UI (roving focus, typeahead, Escape to close). Items are 44 px tall. */
export const DropdownMenu = {
  Root: MenuPrimitive.Root,
  Trigger: MenuPrimitive.Trigger,
  Group: MenuPrimitive.Group,
  Content,
  Item,
  Separator,
  GroupHeading,
  CheckboxItem,
  /** A single-select group of `RadioItem`s (`value` / `onValueChange`). */
  RadioGroup: MenuPrimitive.RadioGroup,
  RadioItem,
};
