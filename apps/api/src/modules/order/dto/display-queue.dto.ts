import type { BusinessPalette } from '@ocopus/domain';

/**
 * `GET /display/:slug/queue` (BE-PUB-02), for the OpenAPI document only.
 * Order numbers and statuses: no customer field and no business id, ever
 * (brief §7.1; a spec pins the key set).
 */
export class DisplayQueueOrderDto {
  id: string;
  orderNumber: string;
  dailyNumber: number | null;
  /** The number called at the counter: daily number, else last 4 (D7). */
  callNumber: string;
  /** active | preparing | ready | serving | completed (members only) */
  status: string;
  orderType: string;
  createdAt: string;
  updatedAt: string;
  /** When it last became ready (`ready` / `serving`), else null. */
  readyAt: string | null;
  /** When it was collected (`completed`, members only, last 30 min). */
  completedAt: string | null;
}

export class DisplayQueueDto {
  businessName: string;
  businessLogo: string | null;
  /** IANA zone for the board clock; Asia/Kolkata when the stored zone is UTC or empty (D19). */
  timezone: string;
  palette: BusinessPalette;
  /** Minutes a ready order stays on the public board (1–30, default 5). */
  readyWindowMinutes: number;
  /** Server clock (ISO), so a screen can correct its own clock skew. */
  serverTime: string;
  orders: DisplayQueueOrderDto[];
}
