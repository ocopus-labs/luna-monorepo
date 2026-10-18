import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FloorArea, FloorFixture, Prisma } from '@prisma/client';
import {
  DEFAULT_FIXTURE_SIZES,
  FLOOR_LIMITS,
  boxOutsideCanvas,
  defaultTableSize,
  seatLayoutError,
  type FloorUpdateReason,
  type TableSeatLayout,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { TableService } from 'src/modules/table';
import { AuditLogService } from 'src/lib/common';
import { emitFloorUpdated } from 'src/lib/events';
import {
  bumpLayoutVersion,
  findAreaOrFail,
  floorAreaNotFound,
  floorLayoutConflict,
  floorLayoutInvalid,
  positionWithoutFloor,
} from 'src/lib/tables';
import {
  CreateFloorAreaDto,
  CreateFloorFixtureDto,
  SaveFloorLayoutDto,
  UpdateFloorAreaDto,
  UpdateFloorFixtureDto,
} from './dto';

type Tx = Prisma.TransactionClient;
type LiveTable = Awaited<ReturnType<TableService['findAll']>>[number];

/** A table as the floor plan reads it: stored row plus a resolved footprint. */
export type FloorTable = LiveTable & {
  dimensions: { width: number; height: number };
};

export type FloorAreaWithItems = FloorArea & {
  tables: FloorTable[];
  fixtures: FloorFixture[];
};

interface VersionBump {
  areaId: string;
  layoutVersion: number;
  reason: FloorUpdateReason;
}

/** Fill in the default footprint for a table stored without dimensions. */
export function withFootprint(table: LiveTable): FloorTable {
  const stored = table.dimensions as {
    width?: number;
    height?: number;
  } | null;
  const fallback = defaultTableSize(table.shape, table.capacity);
  return {
    ...table,
    dimensions: {
      width: typeof stored?.width === 'number' ? stored.width : fallback.width,
      height:
        typeof stored?.height === 'number' ? stored.height : fallback.height,
    },
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

function nameTaken(): ConflictException {
  return new ConflictException({
    code: 'FLOOR_AREA_NAME_TAKEN',
    message: 'Another floor area already has that name.',
  });
}

/** Ids that occur more than once. */
function duplicates(ids: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  return [...dup];
}

/**
 * Floor areas (rooms/floors), their fixtures and the atomic layout save.
 * Every query is scoped by `restaurantId`; ids from the request are looked up
 * under the business before they are trusted.
 */
@Injectable()
export class FloorPlanService {
  private readonly logger = new Logger(FloorPlanService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tableService: TableService,
    private readonly auditLogService: AuditLogService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private emit(restaurantId: string, bumps: VersionBump[]): void {
    for (const b of bumps) {
      emitFloorUpdated(
        this.eventEmitter,
        restaurantId,
        b.areaId,
        b.layoutVersion,
        b.reason,
      );
    }
  }

  // ── Reads ────────────────────────────────────────────────────────────

  /**
   * Every area with its tables (live status, today's bookings and session
   * totals, as `GET /tables`) and fixtures, in one call. Tables with no area
   * come back in `unassignedTables`.
   */
  async listAreas(restaurantId: string): Promise<{
    areas: FloorAreaWithItems[];
    unassignedTables: FloorTable[];
  }> {
    const [areas, tables] = await Promise.all([
      this.prisma.floorArea.findMany({
        where: { restaurantId },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        include: {
          fixtures: {
            where: { restaurantId },
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          },
        },
      }),
      this.tableService.findAll(restaurantId),
    ]);

    const byArea = new Map<string, FloorTable[]>();
    const unassignedTables: FloorTable[] = [];
    for (const table of tables) {
      const row = withFootprint(table);
      const list = table.areaId ? byArea.get(table.areaId) : undefined;
      if (list) list.push(row);
      else if (table.areaId) byArea.set(table.areaId, [row]);
      else unassignedTables.push(row);
    }
    const known = new Set(areas.map((a) => a.id));
    // An areaId not in the list cannot happen with the FK; treat as unassigned.
    for (const [areaId, rows] of byArea) {
      if (!known.has(areaId)) unassignedTables.push(...rows);
    }

    return {
      areas: areas.map((area) => ({
        ...area,
        tables: byArea.get(area.id) ?? [],
      })),
      unassignedTables,
    };
  }

  async getArea(
    restaurantId: string,
    areaId: string,
  ): Promise<FloorAreaWithItems> {
    const area = await this.prisma.floorArea.findFirst({
      where: { id: areaId, restaurantId },
      include: {
        fixtures: {
          where: { restaurantId },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    if (!area) throw floorAreaNotFound(areaId);
    const tables = await this.tableService.findAll(restaurantId, { areaId });
    return { ...area, tables: tables.map(withFootprint) };
  }

  // ── Areas ────────────────────────────────────────────────────────────

  async createArea(
    restaurantId: string,
    dto: CreateFloorAreaDto,
    userId: string,
  ): Promise<FloorAreaWithItems> {
    const count = await this.prisma.floorArea.count({
      where: { restaurantId },
    });
    if (count >= FLOOR_LIMITS.areasMax) {
      throw new ConflictException({
        code: 'FLOOR_AREA_LIMIT',
        message: `A business can have at most ${FLOOR_LIMITS.areasMax} floor areas.`,
      });
    }
    let area: FloorArea;
    try {
      area = await this.prisma.floorArea.create({
        data: {
          restaurantId,
          ...dto,
          name: dto.name.trim(),
          sortOrder: dto.sortOrder ?? count,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    }

    await this.auditLogService.create(
      restaurantId,
      userId,
      'CREATE',
      'floor_area',
      area.id,
      { name: area.name },
    );
    this.emit(restaurantId, [
      {
        areaId: area.id,
        layoutVersion: area.layoutVersion,
        reason: 'area_created',
      },
    ]);
    return { ...area, tables: [], fixtures: [] };
  }

  async updateArea(
    restaurantId: string,
    areaId: string,
    dto: UpdateFloorAreaDto,
    userId: string,
  ): Promise<FloorAreaWithItems> {
    const resized = dto.width !== undefined || dto.height !== undefined;

    const area = await this.prisma.$transaction(async (tx) => {
      const current = await findAreaOrFail(tx, restaurantId, areaId);
      if (resized) {
        await this.assertItemsFit(tx, restaurantId, areaId, {
          width: dto.width ?? current.width,
          height: dto.height ?? current.height,
        });
      }
      try {
        return await tx.floorArea.update({
          where: { id: areaId, restaurantId },
          data: {
            ...dto,
            ...(dto.name !== undefined && { name: dto.name.trim() }),
            // A smaller canvas can invalidate an open editor's layout.
            ...(resized && { layoutVersion: { increment: 1 } }),
          },
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw nameTaken();
        throw error;
      }
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE',
      'floor_area',
      areaId,
      { updatedFields: Object.keys(dto) },
    );
    this.emit(restaurantId, [
      { areaId, layoutVersion: area.layoutVersion, reason: 'area_updated' },
    ]);
    return this.getArea(restaurantId, areaId);
  }

  /**
   * Refused (409 `FLOOR_AREA_NOT_EMPTY`) while tables remain: deleting would
   * drop them off the plan. Move them first. Fixtures go with the area.
   */
  async deleteArea(
    restaurantId: string,
    areaId: string,
    userId: string,
  ): Promise<void> {
    const lastVersion = await this.prisma.$transaction(async (tx) => {
      const area = await findAreaOrFail(tx, restaurantId, areaId);
      const tableCount = await tx.table.count({
        where: { restaurantId, areaId },
      });
      if (tableCount > 0) {
        throw new ConflictException({
          code: 'FLOOR_AREA_NOT_EMPTY',
          message: `Move the ${tableCount} table${tableCount === 1 ? '' : 's'} in ${area.name} to another area first.`,
          details: { tableCount, area: area.name },
        });
      }
      await tx.floorFixture.deleteMany({ where: { restaurantId, areaId } });
      await tx.floorArea.deleteMany({ where: { id: areaId, restaurantId } });
      return area.layoutVersion + 1;
    });

    await this.auditLogService.create(
      restaurantId,
      userId,
      'DELETE',
      'floor_area',
      areaId,
      {},
    );
    this.emit(restaurantId, [
      { areaId, layoutVersion: lastVersion, reason: 'area_deleted' },
    ]);
  }

  /** 400 listing the tables and fixtures that would sit outside `canvas`. */
  private async assertItemsFit(
    tx: Tx,
    restaurantId: string,
    areaId: string,
    canvas: { width: number; height: number },
  ): Promise<void> {
    const [tables, fixtures] = await Promise.all([
      tx.table.findMany({
        where: { restaurantId, areaId },
        select: {
          id: true,
          position: true,
          dimensions: true,
          shape: true,
          capacity: true,
        },
      }),
      tx.floorFixture.findMany({
        where: { restaurantId, areaId },
        select: { id: true, x: true, y: true, width: true, height: true },
      }),
    ]);
    const outside: string[] = [];
    for (const t of tables) {
      const pos = (t.position ?? {}) as { x?: number; y?: number };
      const dims = (t.dimensions ?? defaultTableSize(t.shape, t.capacity)) as {
        width: number;
        height: number;
      };
      const box = {
        x: Number(pos.x ?? 0),
        y: Number(pos.y ?? 0),
        width: dims.width,
        height: dims.height,
      };
      if (boxOutsideCanvas(box, canvas)) outside.push(t.id);
    }
    for (const f of fixtures) {
      if (boxOutsideCanvas(f, canvas)) outside.push(f.id);
    }
    if (outside.length) {
      throw floorLayoutInvalid(
        'Tables or fixtures would sit outside the smaller canvas. Move them first.',
        outside,
      );
    }
  }

  // ── Fixtures ─────────────────────────────────────────────────────────

  async createFixture(
    restaurantId: string,
    areaId: string,
    dto: CreateFloorFixtureDto,
  ): Promise<FloorFixture> {
    const size = DEFAULT_FIXTURE_SIZES[dto.kind];
    const width = dto.width ?? size.width;
    const height = dto.height ?? size.height;

    const { fixture, layoutVersion } = await this.prisma.$transaction(
      async (tx) => {
        const area = await findAreaOrFail(tx, restaurantId, areaId);
        const count = await tx.floorFixture.count({
          where: { restaurantId, areaId },
        });
        if (count >= FLOOR_LIMITS.fixturesPerAreaMax) {
          throw floorLayoutInvalid(
            `An area can have at most ${FLOOR_LIMITS.fixturesPerAreaMax} fixtures.`,
          );
        }
        assertFits(area, { x: dto.x, y: dto.y, width, height });
        const created = await tx.floorFixture.create({
          data: {
            restaurantId,
            areaId,
            kind: dto.kind,
            x: dto.x,
            y: dto.y,
            width,
            height,
            rotation: dto.rotation ?? 0,
            label: dto.label ?? null,
            color: dto.color ?? null,
            sortOrder: count,
          },
        });
        return {
          fixture: created,
          layoutVersion: await bumpLayoutVersion(tx, restaurantId, areaId),
        };
      },
    );
    this.emit(restaurantId, [{ areaId, layoutVersion, reason: 'fixture' }]);
    return fixture;
  }

  async updateFixture(
    restaurantId: string,
    areaId: string,
    fixtureId: string,
    dto: UpdateFloorFixtureDto,
  ): Promise<FloorFixture> {
    const { fixture, layoutVersion } = await this.prisma.$transaction(
      async (tx) => {
        const area = await findAreaOrFail(tx, restaurantId, areaId);
        const current = await this.findFixtureOrFail(
          tx,
          restaurantId,
          areaId,
          fixtureId,
        );
        const next = { ...current, ...stripUndefined(dto) };
        assertFits(area, next, fixtureId);
        const updated = await tx.floorFixture.update({
          where: { id: fixtureId, restaurantId },
          data: {
            kind: next.kind,
            x: next.x,
            y: next.y,
            width: next.width,
            height: next.height,
            rotation: next.rotation,
            label: next.label,
            color: next.color,
          },
        });
        return {
          fixture: updated,
          layoutVersion: await bumpLayoutVersion(tx, restaurantId, areaId),
        };
      },
    );
    this.emit(restaurantId, [{ areaId, layoutVersion, reason: 'fixture' }]);
    return fixture;
  }

  async deleteFixture(
    restaurantId: string,
    areaId: string,
    fixtureId: string,
  ): Promise<void> {
    const layoutVersion = await this.prisma.$transaction(async (tx) => {
      await findAreaOrFail(tx, restaurantId, areaId);
      await this.findFixtureOrFail(tx, restaurantId, areaId, fixtureId);
      await tx.floorFixture.deleteMany({
        where: { id: fixtureId, areaId, restaurantId },
      });
      return bumpLayoutVersion(tx, restaurantId, areaId);
    });
    this.emit(restaurantId, [{ areaId, layoutVersion, reason: 'fixture' }]);
  }

  private async findFixtureOrFail(
    tx: Tx,
    restaurantId: string,
    areaId: string,
    fixtureId: string,
  ): Promise<FloorFixture> {
    const fixture = await tx.floorFixture.findFirst({
      where: { id: fixtureId, areaId, restaurantId },
    });
    if (!fixture) throw fixtureNotFound(fixtureId);
    return fixture;
  }

  // ── Layout save ──────────────────────────────────────────────────────

  /**
   * `PUT …/layout`: tables and the full fixture set in one transaction,
   * guarded by `expectedVersion`. The version bump is the first write and is
   * conditional on the expected version, so of two concurrent saves the
   * second waits on the row lock, then matches nothing and gets the 409.
   */
  async saveLayout(
    restaurantId: string,
    areaId: string,
    dto: SaveFloorLayoutDto,
    userId: string,
  ): Promise<FloorAreaWithItems> {
    const tableIds = dto.tables.map((t) => t.id);
    const fixtureIds = dto.fixtures
      .map((f) => f.id)
      .filter((id): id is string => !!id);
    const dupTables = duplicates(tableIds);
    if (dupTables.length) {
      throw floorLayoutInvalid('A table is listed twice.', dupTables);
    }
    const dupFixtures = duplicates(fixtureIds);
    if (dupFixtures.length) {
      throw floorLayoutInvalid('A fixture is listed twice.', dupFixtures);
    }

    const bumps = await this.prisma.$transaction(
      async (tx) => {
        const area = await findAreaOrFail(tx, restaurantId, areaId);
        const claimed = await tx.floorArea.updateMany({
          where: {
            id: areaId,
            restaurantId,
            layoutVersion: dto.expectedVersion,
          },
          data: { layoutVersion: { increment: 1 } },
        });
        if (claimed.count !== 1) {
          const now = await findAreaOrFail(tx, restaurantId, areaId);
          throw floorLayoutConflict(areaId, now.layoutVersion);
        }
        const result: VersionBump[] = [
          {
            areaId,
            layoutVersion: dto.expectedVersion + 1,
            reason: 'layout',
          },
        ];

        // Tables: every id must be this business's.
        const stored = tableIds.length
          ? await tx.table.findMany({
              where: { id: { in: tableIds }, restaurantId },
              select: {
                id: true,
                capacity: true,
                areaId: true,
                position: true,
                seatLayout: true,
              },
            })
          : [];
        const byId = new Map(stored.map((t) => [t.id, t]));
        const unknown = tableIds.filter((id) => !byId.has(id));
        if (unknown.length) {
          throw floorLayoutInvalid(
            'Some tables are not tables of this business.',
            unknown,
          );
        }

        const sourceAreas = new Set<string>();
        for (const t of dto.tables) {
          const current = byId.get(t.id);
          if (!current) throw floorLayoutInvalid('Unknown table.', [t.id]);
          assertFits(area, t, t.id);
          let seatLayout: object | typeof Prisma.DbNull | undefined;
          if (t.seatLayout !== undefined) {
            const error = seatLayoutError(
              t.shape,
              current.capacity,
              t.seatLayout,
            );
            if (error) throw floorLayoutInvalid(error, [t.id]);
            seatLayout = t.seatLayout ? { ...t.seatLayout } : Prisma.DbNull;
          } else if (
            current.seatLayout &&
            seatLayoutError(
              t.shape,
              current.capacity,
              current.seatLayout as unknown as TableSeatLayout,
            )
          ) {
            seatLayout = Prisma.DbNull;
          }

          const position: Record<string, unknown> = {
            ...positionWithoutFloor(current.position),
            x: t.x,
            y: t.y,
          };
          if (t.section === null) delete position.section;
          else if (t.section !== undefined) position.section = t.section;

          if (current.areaId && current.areaId !== areaId) {
            sourceAreas.add(current.areaId);
          }
          await tx.table.update({
            where: { id: t.id, restaurantId },
            data: {
              areaId,
              position: position as object,
              dimensions: { width: t.width, height: t.height },
              rotation: t.rotation,
              shape: t.shape,
              ...(seatLayout !== undefined && { seatLayout }),
            },
          });
        }
        for (const source of sourceAreas) {
          result.push({
            areaId: source,
            layoutVersion: await bumpLayoutVersion(tx, restaurantId, source),
            reason: 'table',
          });
        }

        // Fixtures: the full set. Known ids must already be in this area.
        const existing = await tx.floorFixture.findMany({
          where: { restaurantId, areaId },
          select: { id: true },
        });
        const existingIds = new Set(existing.map((f) => f.id));
        const strangers = fixtureIds.filter((id) => !existingIds.has(id));
        if (strangers.length) {
          throw floorLayoutInvalid(
            'Some fixtures are not in this floor area.',
            strangers,
          );
        }
        dto.fixtures.forEach((f, i) =>
          assertFits(area, f, f.id ?? `fixtures[${i}]`),
        );

        await tx.floorFixture.deleteMany({
          where: { restaurantId, areaId, id: { notIn: fixtureIds } },
        });
        const creates: Prisma.FloorFixtureCreateManyInput[] = [];
        for (const [i, f] of dto.fixtures.entries()) {
          const data = {
            kind: f.kind,
            x: f.x,
            y: f.y,
            width: f.width,
            height: f.height,
            rotation: f.rotation,
            label: f.label ?? null,
            color: f.color ?? null,
            sortOrder: i,
          };
          if (f.id) {
            await tx.floorFixture.update({
              where: { id: f.id, restaurantId },
              data,
            });
          } else {
            creates.push({ ...data, restaurantId, areaId });
          }
        }
        if (creates.length) {
          await tx.floorFixture.createMany({ data: creates });
        }
        return result;
      },
      { timeout: 20000 },
    );

    await this.auditLogService.create(
      restaurantId,
      userId,
      'UPDATE_LAYOUT',
      'floor_area',
      areaId,
      {
        tables: dto.tables.length,
        fixtures: dto.fixtures.length,
        layoutVersion: dto.expectedVersion + 1,
      },
    );
    this.emit(restaurantId, bumps);
    this.logger.log(
      `Floor layout saved for area ${areaId} (v${dto.expectedVersion + 1})`,
    );
    return this.getArea(restaurantId, areaId);
  }
}

function fixtureNotFound(fixtureId: string): NotFoundException {
  return new NotFoundException(`Fixture ${fixtureId} not found`);
}

function assertFits(
  area: { width: number; height: number },
  box: { x: number; y: number; width: number; height: number },
  id?: string,
): void {
  const error = boxOutsideCanvas(box, area);
  if (error) {
    throw floorLayoutInvalid(
      `An item does not fit the floor area: ${error}`,
      id ? [id] : undefined,
    );
  }
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}
