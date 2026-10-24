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

  async list(businessId: string, query: ListResourcesQueryDto = {}) {
    return this.prisma.resource.findMany({
      where: {
        businessId,
        ...(query.status ? { status: query.status } : {}),
      },
      // The salon's own preferred order. Availability fills resources in this
      // order too, so the grid matches how the floor actually gets used.
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async get(businessId: string, id: string) {
    const resource = await this.prisma.resource.findFirst({
      where: { id, businessId },
    });
    if (!resource) throw new NotFoundException('Resource not found');
    return resource;
  }

  async create(
    businessId: string,
    actorUserId: string,
    dto: CreateResourceDto,
  ) {
    const created = await this.prisma.resource
      .create({
        data: {
          businessId,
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
      businessId,
      actorUserId,
      'resource.create',
      'resource',
      created.id,
      { name: created.name, type: created.type },
    );

    return created;
  }

  async update(
    businessId: string,
    actorUserId: string,
    id: string,
    dto: UpdateResourceDto,
  ) {
    const existing = await this.get(businessId, id);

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
      businessId,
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
  async remove(businessId: string, actorUserId: string, id: string) {
    const existing = await this.get(businessId, id);

    const used = await this.prisma.appointment.count({
      where: { businessId, resourceId: id },
    });
    if (used > 0) {
      throw new BadRequestException(
        `"${existing.name}" has ${used} appointment${used === 1 ? '' : 's'} against it. Mark it inactive instead — deleting would erase where that work happened.`,
      );
    }

    await this.prisma.resource.delete({ where: { id } });
    await this.audit.create(
      businessId,
      actorUserId,
      'resource.delete',
      'resource',
      id,
      { name: existing.name },
    );

    return { message: 'Resource removed' };
  }

  /** `@@unique([businessId, name])` surfacing as a sentence. */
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
