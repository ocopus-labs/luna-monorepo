import type { Prisma } from '@prisma/client';
import { TABLE_STATUSES } from '@ocopus/domain';
import { generateTablePin } from 'src/lib/qr-abuse/qr-abuse';

type PinDb = Pick<Prisma.TransactionClient, 'table'>;

/**
 * A table row without the QR secrets in its session: `qrPinDevices` always
 * (device hashes are for the PIN check only), and `qrPin` too unless
 * `keepPin`. Table reads drop both; staff read the PIN from
 * `GET …/tables/:id/qr-pin`. Responses also go through `presentTable`.
 */
export function redactTableQr<T extends { currentSession?: unknown }>(
  table: T,
  keepPin = false,
): T {
  const s = table.currentSession as Record<string, unknown> | null | undefined;
  if (!s || typeof s !== 'object') return table;
  if (!('qrPinDevices' in s) && (keepPin || !('qrPin' in s))) return table;
  const rest: Record<string, unknown> = { ...s };
  delete rest.qrPinDevices;
  if (!keepPin) delete rest.qrPin;
  return { ...table, currentSession: rest };
}

/** A session JSON without its QR secrets (for audit rows). */
export function sessionWithoutQrSecrets(
  session: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!session) return session;
  const rest: Record<string, unknown> = { ...session };
  delete rest.qrPin;
  delete rest.qrPinDevices;
  return rest;
}

/** The PIN on a session JSON, if it has one. */
export function sessionQrPin(session: unknown): string | null {
  const pin = (session as { qrPin?: unknown } | null)?.qrPin;
  return typeof pin === 'string' && /^\d{4}$/.test(pin) ? pin : null;
}

/**
 * The 4-digit QR PIN of the table's current session (BE-OO-26), generated
 * and stored on `currentSession.qrPin` when the session doesn't have one yet
 * (sessions started before PINs existed, or a table set `occupied` by hand
 * with no session). `null` when the table isn't seated: no session, no PIN.
 *
 * Staff-only: the PIN lives in the session JSON, which no route returns
 * (table reads, MCP output and audit rows drop it, see `redactTableQr` and
 * `presentTable`); `GET …/tables/:id/qr-pin` and the KOT are the readers.
 * The write is conditional on the row's `updatedAt`, so it can't overwrite a
 * session change made since the read; on a lost race the winner's PIN is
 * read back.
 */
export async function ensureTableQrPin(
  db: PinDb,
  restaurantId: string,
  tableId: string,
): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const table = await db.table.findFirst({
      where: { id: tableId, restaurantId },
      select: { status: true, currentSession: true, updatedAt: true },
    });
    if (!table || table.status !== TABLE_STATUSES.OCCUPIED) return null;
    const existing = sessionQrPin(table.currentSession);
    if (existing) return existing;

    const session = (table.currentSession ?? {
      startedAt: new Date().toISOString(),
      source: 'manual',
    }) as Record<string, unknown>;
    const pin = generateTablePin();
    const written = await db.table.updateMany({
      where: {
        id: tableId,
        restaurantId,
        status: TABLE_STATUSES.OCCUPIED,
        updatedAt: table.updatedAt,
      },
      data: {
        currentSession: { ...session, qrPin: pin },
      },
    });
    if (written.count === 1) return pin;
  }
  return null;
}
