/**
 * Stacking for modal surfaces (Dialog, Sheet, ConfirmDialog).
 *
 * They used to share one `z-50`, so which one painted on top depended on
 * where Bits UI's portal landed in `<body>`, not on which opened last: a
 * step-up 2FA dialog mounted in the admin shell opened *behind* the
 * impersonate dialog, and table dialogs opened behind the tablet's table
 * sheet. Each surface now takes the next layer when it opens, so the latest
 * one is always on top. The counter resets once every surface is closed.
 *
 * Floating content (Select, Combobox, Popover, Dropdown, Tooltip) sits on
 * `FLOATING_LAYER`, above any modal, and toasts above that.
 */
export const MODAL_BASE_LAYER = 50;

let openCount = 0;
let top = MODAL_BASE_LAYER;

/** Take the next layer for a surface that just opened; pair with `releaseLayer`. */
export function acquireLayer(): number {
  openCount += 1;
  top += 1;
  return top;
}

/** Give back a layer when its surface closes. */
export function releaseLayer(): void {
  openCount -= 1;
  if (openCount <= 0) {
    openCount = 0;
    top = MODAL_BASE_LAYER;
  }
}
