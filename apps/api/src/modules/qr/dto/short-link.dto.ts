/** `GET /public/qr/:code` (PR D1): where a printed short link goes. */
export class ShortLinkTargetDto {
  /** The business's slug (the guest menu is `/order/<slug>/<tableNumber>`). */
  slug: string;
  /** The table's number, as in the menu URL. */
  tableNumber: string;
  /**
   * The table's current QR token (`?t=`), or null for a table whose code
   * predates tokens (its menu opens without one).
   */
  token: string | null;
}
