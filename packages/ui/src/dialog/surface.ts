/**
 * The modal surface shared by `Dialog.Content` and `ConfirmDialog`.
 *
 * Two modes, chosen by CSS alone (no layout flash on SSR, no JS):
 *
 * - **Bottom drawer** (`drawer:` variant in styles.css) when the viewport is
 *   narrower than 1024 px **or** the primary pointer is coarse. Phones,
 *   portrait tablets, and touch tablets in landscape (an iPad at 1180 px)
 *   all get the drawer; a desktop or laptop with a mouse does not. Full
 *   width up to 40 rem, centred above that, rounded top, a grab handle,
 *   at most 90dvh with its own scroll, and the home-indicator inset kept
 *   clear with a transparent bottom border (so callers that set `p-0` and
 *   lay out their own header/body/footer keep it too).
 * - **Centred dialog** otherwise; callers' `max-w-*`/`w-*` classes size it.
 *
 * Both modes refuse to scroll sideways: one `minmax(0, 1fr)` column so a
 * wide child (tender tiles, a long URL, a table) can't widen the track,
 * long words wrap, and `overflow-x: hidden` is the last-resort guard.
 * Tables scroll inside their own `Table.Root` container.
 */
export const dialogSurface = [
  'fixed z-50 grid grid-cols-[minmax(0,1fr)] content-start gap-4 bg-popover p-6 text-popover-foreground',
  'overflow-x-hidden overflow-y-auto overscroll-contain wrap-break-word',
  // Centred dialog (desktop, fine pointer).
  'top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2',
  'rounded-xl border shadow-lg data-[state=open]:animate-dialog-in',
  // Bottom drawer (phones and tablets).
  'drawer:top-auto drawer:right-0 drawer:bottom-0 drawer:left-0 drawer:mx-auto drawer:w-full drawer:max-w-[40rem]',
  'drawer:max-h-[90dvh] drawer:translate-none drawer:rounded-t-2xl drawer:rounded-b-none',
  'drawer:border-b-[length:env(safe-area-inset-bottom)] drawer:border-b-transparent',
  'drawer:data-[state=open]:animate-sheet-in-bottom',
].join(' ');

/**
 * Footer of a dialog surface. Centred: buttons right-aligned in a row that
 * wraps rather than overflowing. Drawer: it sticks to the bottom while the
 * body scrolls under it (its background bleeds over the side and bottom
 * padding with a clipped spread shadow, which never adds scroll width), and
 * from `sm` up the buttons share the width equally; on phones they stack.
 */
export const dialogFooter = [
  'flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end',
  'dialog-drawer:sticky dialog-drawer:bottom-0 dialog-drawer:z-10 dialog-drawer:bg-popover',
  'dialog-drawer:shadow-[0_0_0_1.5rem_var(--color-popover)] dialog-drawer:[clip-path:inset(0_-1.5rem_-1.5rem)]',
  'dialog-drawer:sm:*:flex-1',
].join(' ');
