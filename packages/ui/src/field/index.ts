import Root from './FieldRoot.svelte';
import Label from './FieldLabel.svelte';
import Description from './FieldDescription.svelte';
import Error from './FieldError.svelte';

/**
 * Labelled form fields: `Field.Root` + `Field.Label` + a control (+
 * `Field.Description`, `Field.Error`). The control picks up its id,
 * `aria-describedby`, `aria-invalid` and `required` from the root.
 */
export const Field = { Root, Label, Description, Error };
export { getFieldContext, mergeDescribedBy, type FieldContext } from './context';
