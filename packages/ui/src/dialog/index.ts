import { Dialog as DialogPrimitive } from 'bits-ui';
import Content from './DialogContent.svelte';
import Title from './DialogTitle.svelte';
import Description from './DialogDescription.svelte';
import Header from './DialogHeader.svelte';
import Footer from './DialogFooter.svelte';

/**
 * Modal dialog on Bits UI: focus is trapped and restored, Escape closes, and
 * `Title` + `Description` label it. Use `Trigger`/`Close` with a `child`
 * snippet to render our `Button`.
 */
export const Dialog = {
  Root: DialogPrimitive.Root,
  Trigger: DialogPrimitive.Trigger,
  Close: DialogPrimitive.Close,
  Content,
  Header,
  Footer,
  Title,
  Description,
};
