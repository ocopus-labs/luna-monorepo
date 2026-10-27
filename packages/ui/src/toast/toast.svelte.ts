/**
 * Toasts: one host (`<Toaster />`, mounted once in the root layout) and one
 * store. Toasts are for confirmations and background results; anything the
 * user must act on stays inline (PRD 00 §7: never replace an inline error with
 * a toast).
 *
 * The store is module state, so it is browser-only: `show()` is a no-op during
 * SSR, otherwise one request's toast could leak into another user's render.
 */

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastOptions {
  description?: string;
  /** ms; `0` keeps it until dismissed. Errors default to 8 s, others 5 s. */
  duration?: number;
  action?: {
    label: string;
    onClick: () => void;
    /** `button`: a small filled button (a decision such as Reload); default a link. */
    style?: 'link' | 'button';
  };
  /** Called when the user closes it with the close button (not on the action). */
  onDismiss?: () => void;
  /**
   * A visible, named dismissal beside a `button` action, e.g. "Later". It
   * and the close button both call `onDismiss`.
   */
  dismissLabel?: string;
  /**
   * `top`: the toast stack moves to the top while this toast shows (top-right
   * on desktop), so a persistent toast never covers a bottom action bar (the
   * POS bill panel, the setup wizard's Save and continue; QA ONB-8).
   */
  placement?: 'default' | 'top';
}

export interface ToastItem extends ToastOptions {
  readonly id: number;
  readonly tone: ToastTone;
  readonly title: string;
}

const MAX_VISIBLE = 4;

class ToastStore {
  items = $state<ToastItem[]>([]);
  #next = 1;
  #timers = new Map<number, ReturnType<typeof setTimeout>>();

  show(tone: ToastTone, title: string, options: ToastOptions = {}): number {
    if (typeof window === 'undefined') return 0;
    const id = this.#next++;
    this.items = [...this.items, { id, tone, title, ...options }].slice(-MAX_VISIBLE);
    const duration = options.duration ?? (tone === 'error' ? 8000 : 5000);
    if (duration > 0) {
      this.#timers.set(
        id,
        setTimeout(() => this.dismiss(id), duration),
      );
    }
    return id;
  }

  dismiss(id: number): void {
    const timer = this.#timers.get(id);
    if (timer) clearTimeout(timer);
    this.#timers.delete(id);
    this.items = this.items.filter((t) => t.id !== id);
  }

  clear(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    this.items = [];
  }
}

export const toastStore = new ToastStore();

export const toast = {
  info: (title: string, options?: ToastOptions) => toastStore.show('info', title, options),
  success: (title: string, options?: ToastOptions) => toastStore.show('success', title, options),
  warning: (title: string, options?: ToastOptions) => toastStore.show('warning', title, options),
  error: (title: string, options?: ToastOptions) => toastStore.show('error', title, options),
  dismiss: (id: number) => toastStore.dismiss(id),
  clear: () => toastStore.clear(),
};
