import { NotFoundException } from '@nestjs/common';
import { Prisma, type DataSubjectRequest } from '@prisma/client';
import {
  DSR_CLOSED_STATUSES,
  DSR_OPEN_STATUSES,
  dsrDueAt,
  dsrReference,
  type DsrChannel,
  type DsrKind,
  type DsrRegime,
  type DsrResolution,
  type DsrStatus,
  type DsrSubjectKind,
} from '@ocopus/domain';
import { randomUUID } from 'crypto';

/**
 * The data-subject request ledger (compliance PR-4). Every path that answers
 * a request writes one row here: the self-service exports and deletions of
 * staff and end-customer accounts, a manager's export or erase of a guest,
 * and the public request form. Rows hold ids, codes and timestamps only.
 *
 * Plain functions over a Prisma client or transaction (no module wiring),
 * so the auth, customer-auth and customer modules call them inside the
 * transaction that does the work.
 */

type Db = Pick<Prisma.TransactionClient, 'dataSubjectRequest'>;

export interface OpenDsrInput {
  subjectKind: DsrSubjectKind;
  subjectId?: string | null;
  restaurantId?: string | null;
  kind: DsrKind;
  channel: DsrChannel;
  regime?: DsrRegime;
  status?: DsrStatus;
  /** When the clock started; default now. Ignored for `pending_verification`. */
  receivedAt?: Date;
  handledBy?: string | null;
  resolution?: DsrResolution | null;
  auditRef?: string | null;
}

/** `<table>:<id>`: the row that did the work. */
export const auditRef = (
  table: 'audit_logs' | 'platform_audit_logs' | 'data_export_jobs',
  id: string,
) => `${table}:${id}`;

/** Write a ledger row. A closed status gets `closed_at` = receipt time. */
export async function openDsr(
  db: Db,
  input: OpenDsrInput,
  now: Date = new Date(),
): Promise<DataSubjectRequest> {
  const id = randomUUID();
  const status = input.status ?? 'open';
  const regime = input.regime ?? 'dpdp';
  const pending = status === 'pending_verification';
  const receivedAt = pending ? null : (input.receivedAt ?? now);
  const closed = (DSR_CLOSED_STATUSES as readonly string[]).includes(status);
  return db.dataSubjectRequest.create({
    data: {
      id,
      reference: dsrReference(receivedAt ?? now, id),
      subjectKind: input.subjectKind,
      subjectId: input.subjectId ?? null,
      restaurantId: input.restaurantId ?? null,
      kind: input.kind,
      channel: input.channel,
      regime,
      status,
      receivedAt,
      dueAt: receivedAt ? dsrDueAt(receivedAt, regime) : null,
      handledBy: input.handledBy ?? null,
      closedAt: closed ? now : null,
      resolution: input.resolution ?? null,
      auditRef: input.auditRef ?? null,
    },
  });
}

/** Record a request answered on the spot (self-service export, a manager's erase): open and closed at once. */
export function recordFulfilledDsr(
  db: Db,
  input: Omit<OpenDsrInput, 'status'> & { resolution?: DsrResolution },
  now: Date = new Date(),
): Promise<DataSubjectRequest> {
  return openDsr(
    db,
    {
      ...input,
      status: 'completed',
      resolution: input.resolution ?? 'fulfilled',
    },
    now,
  );
}

export interface CloseDsrInput {
  status: Extract<DsrStatus, 'completed' | 'rejected' | 'withdrawn'>;
  resolution?: DsrResolution | null;
  handledBy?: string | null;
  auditRef?: string | null;
}

/**
 * Close an open request. `scope.restaurantId` (an owner closing their
 * guest's request) must match the row; `null` scope is Luna's admin.
 * Returns null when nothing open matched.
 */
export async function closeDsr(
  db: Db,
  id: string,
  input: CloseDsrInput,
  scope: { restaurantId: string } | null = null,
  now: Date = new Date(),
): Promise<DataSubjectRequest | null> {
  const where: Prisma.DataSubjectRequestWhereInput = {
    id,
    status: { in: [...DSR_OPEN_STATUSES] },
    ...(scope ? { restaurantId: scope.restaurantId } : {}),
  };
  const res = await db.dataSubjectRequest.updateMany({
    where,
    data: {
      status: input.status,
      resolution: input.resolution ?? null,
      closedAt: now,
      ...(input.handledBy !== undefined && { handledBy: input.handledBy }),
      ...(input.auditRef !== undefined && { auditRef: input.auditRef }),
    },
  });
  if (res.count === 0) return null;
  return db.dataSubjectRequest.findFirst({ where: { id } });
}

/**
 * The open request a manager is answering for one of their guests, or 404.
 * Scoped to the business: an id from another business is not found.
 */
export async function loadOpenGuestDsr(
  db: Db,
  restaurantId: string,
  id: string,
): Promise<DataSubjectRequest> {
  const row = await db.dataSubjectRequest.findFirst({
    where: { id, restaurantId, status: { in: [...DSR_OPEN_STATUSES] } },
  });
  if (!row) {
    throw new NotFoundException({
      code: 'PRIVACY_REQUEST_NOT_FOUND',
      message: 'No open privacy request with that id for this business',
    });
  }
  return row;
}

/** Close every open request of one subject and kind (a deletion carried out or cancelled). */
export async function closeOpenDsrsFor(
  db: Db,
  subject: { subjectKind: DsrSubjectKind; subjectId: string; kind: DsrKind },
  input: CloseDsrInput,
  now: Date = new Date(),
): Promise<number> {
  const res = await db.dataSubjectRequest.updateMany({
    where: {
      subjectKind: subject.subjectKind,
      subjectId: subject.subjectId,
      kind: subject.kind,
      status: { in: [...DSR_OPEN_STATUSES] },
    },
    data: {
      status: input.status,
      resolution: input.resolution ?? null,
      closedAt: now,
      ...(input.handledBy !== undefined && { handledBy: input.handledBy }),
      ...(input.auditRef !== undefined && { auditRef: input.auditRef }),
    },
  });
  return res.count;
}
