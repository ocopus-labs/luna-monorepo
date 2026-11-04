import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  IMPORT_FIELDS,
  IMPORT_LIMITS,
  importHeaderKey,
  type ImportEntity,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import type { ImportTemplateDto } from './dto/bulk-import.dto';

/**
 * RX-16: saved column mappings per business and kind (field key → the
 * normalised header), so the next file from the same system maps itself.
 */

export interface TemplateScope {
  businessId: string;
  entity: ImportEntity;
}

export interface SaveTemplateInput extends TemplateScope {
  userId: string;
  name: string;
  /** Field key → the header text the file names it by. */
  mapping: Record<string, string>;
}

const MAX_HEADER = 120;

function templateDto(row: {
  id: string;
  name: string;
  entity: string;
  mapping: unknown;
  createdAt: Date;
}): ImportTemplateDto {
  return {
    id: row.id,
    name: row.name,
    entity: row.entity as ImportEntity,
    mapping: (row.mapping ?? {}) as Record<string, string>,
    createdAt: row.createdAt.toISOString(),
  };
}

const unknownField = (field: string) =>
  new BadRequestException({
    code: 'IMPORT_MAPPING_INVALID',
    message: 'The column mapping names a field Luna doesn’t import.',
    details: { field },
  });

/** A usable header for a known field, else the field is refused. */
function headerKeyOf(
  known: ReadonlySet<string>,
  field: string,
  header: unknown,
): string {
  const usable = typeof header === 'string' && header.length <= MAX_HEADER;
  if (!known.has(field) || !usable) throw unknownField(field);
  return importHeaderKey(header);
}

/** The stored form: field → normalised header (blank headers dropped). */
export function templateMappingOf(
  entity: ImportEntity,
  mapping: Record<string, string> | undefined,
): Record<string, string> {
  const known = new Set(IMPORT_FIELDS[entity].map((d) => d.key));
  const out: Record<string, string> = {};
  for (const [field, header] of Object.entries(mapping ?? {})) {
    const key = headerKeyOf(known, field, header);
    if (key) out[field] = key;
  }
  return out;
}

@Injectable()
export class ImportTemplatesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(scope: TemplateScope): Promise<ImportTemplateDto[]> {
    const rows = await this.prisma.importMappingTemplate.findMany({
      where: { businessId: scope.businessId, entity: scope.entity },
      orderBy: { name: 'asc' },
    });
    return rows.map(templateDto);
  }

  /** Save (or replace, by name) a mapping; at most `maxTemplates` per kind. */
  async save(input: SaveTemplateInput): Promise<ImportTemplateDto> {
    const { businessId, entity } = input;
    const mapping = templateMappingOf(entity, input.mapping);
    const name = input.name.trim().replace(/\s+/g, ' ');
    await this.assertRoom(input, name);
    const row = await this.prisma.importMappingTemplate.upsert({
      where: { businessId_entity_name: { businessId, entity, name } },
      create: { businessId, entity, name, mapping, createdBy: input.userId },
      update: { mapping },
    });
    return templateDto(row);
  }

  /** A new name needs a free slot; replacing one by its name doesn't. */
  private async assertRoom(scope: TemplateScope, name: string): Promise<void> {
    const where = { businessId: scope.businessId, entity: scope.entity };
    const existing = await this.prisma.importMappingTemplate.findFirst({
      where: { ...where, name },
      select: { id: true },
    });
    if (existing) return;
    const count = await this.prisma.importMappingTemplate.count({ where });
    if (count < IMPORT_LIMITS.maxTemplates) return;
    throw new ConflictException({
      code: 'IMPORT_TEMPLATE_LIMIT',
      message: `You can keep ${IMPORT_LIMITS.maxTemplates} saved mappings for this kind of import. Delete one first.`,
    });
  }

  async remove(ref: { businessId: string; id: string }): Promise<void> {
    const out = await this.prisma.importMappingTemplate.deleteMany({
      where: { id: ref.id, businessId: ref.businessId },
    });
    if (!out.count) throw new NotFoundException('Saved mapping not found');
  }
}
