import { Dialog as DialogPrimitive } from 'bits-ui';
import Content from './SheetContent.svelte';
import Title from '../dialog/DialogTitle.svelte';
import Description from '../dialog/DialogDescription.svelte';
import Header from '../dialog/DialogHeader.svelte';
import Footer from '../dialog/DialogFooter.svelte';

/** A dialog that slides in from an edge (the mobile "More" sheet, filters, drawers). */
export const Sheet = {
  Root: DialogPrimitive.Root,
  Trigger: DialogPrimitive.Trigger,
  Close: DialogPrimitive.Close,
  Content,
  Header,
  Footer,
  Title,
  Description,
};
