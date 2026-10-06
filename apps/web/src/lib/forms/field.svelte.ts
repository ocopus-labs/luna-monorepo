/**
 * Form field state with the validation timing from the design brief
 * (docs/frontend/design/auth-onboarding.md §7): a field shows its error after
 * the first blur with something typed, or after a submit; from then on it
 * re-validates as you type, so the error clears the moment it is fixed. A
 * server error for the field (PRD 00 `FND-FR-43`) shows until the value
 * changes.
 */
export class FormField<T = string> {
  value = $state() as T;
  touched = $state(false);
  /** The control, for focusing the first invalid field on submit. */
  ref = $state<HTMLInputElement | null>(null);
  #server = $state<{ message: string; for: T } | null>(null);
  readonly #validate: (value: T) => string | null;

  constructor(initial: T, validate: (value: T) => string | null = () => null) {
    this.value = initial;
    this.#validate = validate;
  }

  /** The message to render under the field, or null. */
  get error(): string | null {
    if (this.#server && this.#server.for === this.value) return this.#server.message;
    return this.touched ? this.#validate(this.value) : null;
  }

  get valid(): boolean {
    return this.#validate(this.value) === null;
  }

  /** `onblur`: start validating once the user has typed something. */
  readonly blur = (): void => {
    if (this.value !== '' && this.value !== null && this.value !== undefined) this.touched = true;
  };

  setServerError(message: string): void {
    this.#server = { message, for: this.value };
    this.touched = true;
  }

  reset(value: T): void {
    this.value = value;
    this.touched = false;
    this.#server = null;
  }
}

/**
 * On submit: show every field's error and focus the first invalid one.
 * Returns true when all are valid.
 */
export interface ValidatableField {
  touched: boolean;
  readonly error: string | null;
  readonly ref: HTMLInputElement | null;
}

export function validateFields(fields: readonly ValidatableField[]): boolean {
  let first: ValidatableField | undefined;
  for (const field of fields) {
    field.touched = true;
    if (!first && field.error) first = field;
  }
  first?.ref?.focus();
  return !first;
}
