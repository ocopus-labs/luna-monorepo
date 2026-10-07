import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_FLOOR_AREA_NAME,
  FLOOR_LIMITS,
  seatLayoutError,
  type TableSeatLayout,
} from '@ocopus/domain';

/**
 * Floor-area helpers shared by the table and floor-plan services. Every
 * query is scoped by `restaurantId`; an `areaId` from a request is untrusted
 * until it has been found under that business.
 */

type AreaDb = Pick<Prisma.TransactionClient, 'floorArea'>;

/** 400 `FLOOR_LAYOUT_INVALID` with a reason the client can show. */
export function floorLayoutInvalid(
  reason: string,
  ids?: string[],
): BadRequestException {
  return new BadRequestException({
    code: 'FLOOR_LAYOUT_INVALID',
    message: reason,
    details: ids?.length ? { reason, ids } : { reason },
  });
}

/** 409 `FLOOR_LAYOUT_CONFLICT`: the editor's version is stale. */
export function floorLayoutConflict(
  areaId: string,
  currentVersion: number,
): ConflictException {
  return new ConflictException({
    code: 'FLOOR_LAYOUT_CONFLICT',
    message:
      'The floor plan was changed on another device. Reload it and make your changes again.',
    details: { areaId, currentVersion },
  });
}

export function floorAreaNotFound(areaId: string): NotFoundException {
  return new NotFoundException(`Floor area ${areaId} not found`);
}

/** 400 when a stored or requested seat layout doesn't fit the table. */
export function assertSeatLayout(
  shape: string,
  capacity: number,
  layout: TableSeatLayout | null | undefined,
  tableId?: string,
): void {
  const error = seatLayoutError(shape, capacity, layout);
  if (error) throw floorLayoutInvalid(error, tableId ? [tableId] : undefined);
}

/** The area with this id under the business, or 404. */
export async function findAreaOrFail(
  db: AreaDb,
  restaurantId: string,
  areaId: string,
) {
  const area = await db.floorArea.findFirst({
    where: { id: areaId, restaurantId },
  });
  if (!area) throw floorAreaNotFound(areaId);
  return area;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/**
 * The area named `name` (case-insensitive), created at the end of the list
 * when missing. Used for the deprecated `position.floor` on table writes and
 * for the business's first table ("Main floor").
 */
export async function findOrCreateAreaByName(
  db: AreaDb,
  restaurantId: string,
  rawName: string,
): Promise<string> {
  const name = rawName.trim().slice(0, FLOOR_LIMITS.areaNameMax);
  if (!name) throw floorLayoutInvalid('The floor area name is empty.');

  const existing = await db.floorArea.findFirst({
    where: { restaurantId, name: { equals: name, mode: 'insensitive' } },
    select: { id: true },
  });
  if (existing) return existing.id;

  const count = await db.floorArea.count({ where: { restaurantId } });
  if (count >= FLOOR_LIMITS.areasMax) {
    throw new ConflictException({
      code: 'FLOOR_AREA_LIMIT',
      message: `A business can have at most ${FLOOR_LIMITS.areasMax} floor areas.`,
    });
  }
  try {
    const created = await db.floorArea.create({
      data: { restaurantId, name, sortOrder: count },
      select: { id: true },
    });
    return created.id;
  } catch (error) {
    // Two first tables created at once: the other request made it.
    if (!isUniqueViolation(error)) throw error;
    const raced = await db.floorArea.findFirst({
      where: { restaurantId, name },
      select: { id: true },
    });
    if (!raced) throw error;
    return raced.id;
  }
}

/** The business's first area by sort order, creating "Main floor" if none. */
export async function defaultAreaId(
  db: AreaDb,
  restaurantId: string,
): Promise<string> {
  const first = await db.floorArea.findFirst({
    where: { restaurantId },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { id: true },
  });
  if (first) return first.id;
  return findOrCreateAreaByName(db, restaurantId, DEFAULT_FLOOR_AREA_NAME);
}

/**
 * The area a table write lands in: an explicit `areaId` (must belong to the
 * business), else the deprecated `position.floor` name, else the default.
 */
export async function resolveTableAreaId(
  db: AreaDb,
  restaurantId: string,
  input: { areaId?: string | null; floor?: string | null },
): Promise<string> {
  if (input.areaId) {
    const area = await findAreaOrFail(db, restaurantId, input.areaId);
    return area.id;
  }
  if (input.floor?.trim()) {
    return findOrCreateAreaByName(db, restaurantId, input.floor);
  }
  return defaultAreaId(db, restaurantId);
}

/** Bump an area's `layoutVersion`; returns the new version. */
export async function bumpLayoutVersion(
  db: AreaDb,
  restaurantId: string,
  areaId: string,
): Promise<number> {
  const area = await db.floorArea.update({
    where: { id: areaId, restaurantId },
    data: { layoutVersion: { increment: 1 } },
    select: { layoutVersion: true },
  });
  return area.layoutVersion;
}
