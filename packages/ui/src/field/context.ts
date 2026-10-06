import { getContext, setContext } from 'svelte';

/**
 * Field context: a `Field.Root` hands its control the ids and state it needs
 * for `aria-describedby`, `aria-invalid` and `required`, so labelled fields are
 * wired the same way everywhere (`FND-FR-88`: errors linked to fields).
 */
export interface FieldContext {
  readonly controlId: string;
  /** Id of the `Field.Label`, for controls a `<label for>` can't name (radio groups, switches in cards). */
  readonly labelId: string;
  readonly descriptionId: string;
  readonly errorId: string;
  readonly invalid: boolean;
  readonly required: boolean;
  readonly disabled: boolean;
  /** Space-separated ids of the description/error currently rendered. */
  readonly describedBy: string | undefined;
  registerDescription(): () => void;
  registerError(): () => void;
}

const KEY = Symbol('ocopus-ui-field');

export function setFieldContext(context: FieldContext): void {
  setContext(KEY, context);
}

export function getFieldContext(): FieldContext | undefined {
  return getContext<FieldContext | undefined>(KEY);
}

/** Merge the field's describedby ids with any the caller passed. */
export function mergeDescribedBy(
  field: FieldContext | undefined,
  own: string | null | undefined,
): string | undefined {
  const ids = [own, field?.describedBy].filter(Boolean).join(' ');
  return ids || undefined;
}
