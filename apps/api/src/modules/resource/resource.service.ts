import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import type {
  CreateResourceDto,
  ListResourcesQueryDto,
  UpdateResourceDto,
} from './dto';

@Injectable()
export class ResourceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async list(restaurantId: string, query: ListResourcesQueryDto = {}) {
    return this.prisma.resource.findMany({
      where: {
        restaurantId,
        ...(query.status ? { status: query.status } : {}),
      },
      // The salon's own preferred order. Availability fills resources in this
      // order too, so the grid matches how the floor actually gets used.
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async get(restaurantId: string, id: string) {
    const resource = await this.prisma.resource.findFirst({
      where: { id, restaurantId },
    });
    if (!resource) throw new NotFoundException('Resource not found');
    return resource;
  }

  async create(
    restaurantId: string,
    actorUserId: string,
    dto: CreateResourceDto,
  ) {
    const created = await this.prisma.resource
      .create({
        data: {
          restaurantId,
          name: dto.name.trim(),
          type: dto.type ?? 'chair',
          sortOrder: dto.sortOrder ?? 0,
          notes: dto.notes ?? null,
        },
      })
      .catch((e: unknown) => {
        throw this.asDuplicateName(e, dto.name);
      });

    await this.audit.create(
      restaurantId,
      actorUserId,
      'resource.create',
      'resource',
      created.id,
      { name: created.name, type: created.type },
    );

    return created;
  }

  async update(
    restaurantId: string,
    actorUserId: string,
    id: string,
    dto: UpdateResourceDto,
  ) {
    const existing = await this.get(restaurantId, id);

    const updated = await this.prisma.resource
      .update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          ...(dto.type !== undefined && { type: dto.type }),
          ...(dto.status !== undefined && { status: dto.status }),
          ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
          ...(dto.notes !== undefined && { notes: dto.notes || null }),
        },
      })
      .catch((e: unknown) => {
        throw this.asDuplicateName(e, dto.name ?? existing.name);
      });

    await this.audit.create(
      restaurantId,
      actorUserId,
      'resource.update',
      'resource',
      id,
      { from: { name: existing.name, status: existing.status }, to: dto },
    );

    return updated;
  }

  /**
   * Retire a resource.
   *
   * Deliberately not a delete. `appointments.resource_id` is `ON DELETE SET
   * NULL`, so removing a room would quietly erase the record of where every
   * past treatment happened — and it would release those rows from the overlap
   * constraint, which is the opposite of what anyone wants. A resource with no
   * history at all is the one case where deleting is honest, so that is the
   * only case allowed.
   */
  async remove(restaurantId: string, actorUserId: string, id: string) {
    const existing = await this.get(restaurantId, id);

    const used = await this.prisma.appointment.count({
      where: { restaurantId, resourceId: id },
    });
    if (used > 0) {
      throw new BadRequestException(
        `"${existing.name}" has ${used} appointment${used === 1 ? '' : 's'} against it. Mark it inactive instead — deleting would erase where that work happened.`,
      );
    }

    await this.prisma.resource.delete({ where: { id } });
    await this.audit.create(
      restaurantId,
      actorUserId,
      'resource.delete',
      'resource',
      id,
      { name: existing.name },
    );

    return { message: 'Resource removed' };
  }

  /** `@@unique([restaurantId, name])` surfacing as a sentence. */
  private asDuplicateName(error: unknown, name: string): unknown {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return new ConflictException(`"${name}" already exists`);
    }
    return error;
  }
}
