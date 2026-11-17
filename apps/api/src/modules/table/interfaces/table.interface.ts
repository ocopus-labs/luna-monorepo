import { Table as PrismaTable } from '@prisma/client';

export type Table = PrismaTable;

export interface TablePosition {
  x: number;
  y: number;
  floor?: string;
  section?: string;
}

export interface TableDimensions {
  width: number;
  height: number;
}

export interface TableQrCode {
  url: string;
  generatedAt: Date;
}

export interface TableSession {
  orderId: string;
  orderNumber: string;
  startedAt: Date;
  customerCount?: number;
  staffId?: string;
  staffName?: string;
  /**
   * BE-OO-26: the session's 4-digit QR PIN. Read only through
   * `GET …/tables/:id/qr-pin` and the KOT; table reads never carry it.
   */
  qrPin?: string;

  /**
   * Live running total for the session's order, resolved on read — NOT stored.
   * The persisted `currentSession` is a snapshot taken at seat time, so anything
   * denormalised here would go stale the moment an item is added, and a stale
   * number is a wrong bill in front of a customer.
   *
   * `null` means the order could not be resolved (deleted, or moved to another
   * restaurant); absent means totals were not requested on this code path.
   */
  currentTotal?: number | null;
  /** Line-item count on the live order. Same read-time resolution as above. */
  itemCount?: number;
  /** Accepted open orders on the table (QA P1-3). */
  openOrderCount?: number;
  /**
   * CQ-23 (PD-14): the party has paid: every open bill is settled, or the
   * bill the session names closed paid. The floor shows "Paid · Clear table";
   * the table is never freed by itself.
   */
  paid?: boolean;
}

export interface TableReservation {
  id: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  partySize: number;
  reservedAt: Date;
  duration: number; // in minutes
  notes?: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'completed';
  createdAt: Date;
}

export interface TableMaintenanceLog {
  action: string;
  notes?: string;
  performedBy: string;
  performedAt: Date;
}

export interface TableSettings {
  minPartySize?: number;
  maxPartySize?: number;
  isReservable?: boolean;
  defaultTurnoverTime?: number; // in minutes
  notes?: string;
}

export {
  TABLE_STATUSES,
  TABLE_SHAPES,
  type TableStatus,
  type TableShape,
} from '@ocopus/domain';
