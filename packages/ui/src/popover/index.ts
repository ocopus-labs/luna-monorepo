import { Popover as PopoverPrimitive } from 'bits-ui';
import Content from './PopoverContent.svelte';

/**
 * A non-modal floating panel anchored to a trigger (Bits UI): Escape and an
 * outside click close it, focus returns to the trigger. Use `Trigger` with a
 * `child` snippet to render our `Button`.
 */
export const Popover = {
  Root: PopoverPrimitive.Root,
  Trigger: PopoverPrimitive.Trigger,
  Close: PopoverPrimitive.Close,
  Content,
};
