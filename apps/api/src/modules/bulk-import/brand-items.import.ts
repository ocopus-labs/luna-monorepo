import { ConflictException, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { v4 as uuidv4 } from 'uuid';
import {
  IMPORT_LIMITS,
  catalogScopesForSections,
  guessImportMapping,
  missingRequiredFields,
  requiresKitchenByDefault,
  type ImportPreset,
} from '@ocopus/domain';
import { Prisma, type Business, type Franchise } from '@prisma/client';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { TenantContext } from 'src/lib/tenant';
import {
  BrandCatalogRepository,
  assembleMenu,
  catalogWriteError,
  loadBrandCatalogRows,
  menuDataOf,
  NO_CATALOG_CHANGE,
  normaliseStyleCode,
} from 'src/modules/catalog';
import type { MenuData } from 'src/modules/menu';
import { PrismaService } from 'src/modules/prisma';
import type {
  ImportDryRunResponseDto,
  ImportInspectResponseDto,
} from './dto/bulk-import.dto';
import type { BrandImportBatchResponseDto } from './dto/brand-import.dto';
import {
  parseMapping,
  readImportTable,
  type UploadedImportFile,
} from './import-file';
import { lower } from './import-item-rows';
import {
  applyItemRows,
  checkItemRows,
  type ApplyItemsResult,
  type RowOutcome,
} from './import-items';
import { readRecords, text, type ImportRecord } from './import-records';
import { countOutcomes, errorRows, previewRows } from './import-responses';
import { ImportTableCache } from './import-table-cache';

/** The brand's franchise (an HQ route's, checked by the caller). */
type FranchiseId = Franchise['id'];
type Currency = Business['currency'];

const HEAD = { revision: 0, menuVersion: 1 } as const;
const BRAND_IMPORT_TX = { timeout: 120_000, maxWait: 10_000 } as const;

/** A code an outlet's own live item holds: the brand can't take it. */
export interface HeldCode {
  code: string;
  outlet: string;
  product: string;
}

/** The style a row belongs to, keyed as `groupStyles` keys it. */
const styleKeyOf = (r: ImportRecord) => {
  const style = text(r, 'styleCode');
  return style ? normaliseStyleCode(style) : lower(text(r, 'name'));
};

/** The outlet item holding one of the row's codes, if any. */
const heldBy = (r: ImportRecord, held: ReadonlyMap<string, HeldCode>) =>
  [text(r, 'sku'), text(r, 'barcode')]
    .filter((c): c is string => !!c)
    .map((c) => held.get(c.trim().toLowerCase()))
    .find((h) => !!h);

const outletItemRow = (r: ImportRecord, h: HeldCode): RowOutcome => ({
  line: r.line,
  action: 'error',
  label: text(r, 'name') ?? text(r, 'sku') ?? '',
  issues: [
    {
      code: 'outlet_item',
      field: 'sku',
      params: { outlet: h.outlet, product: h.product, code: h.code },
    },
  ],
});

/**
 * Style groups (as `groupStyles` keys them) with a row whose SKU / barcode an
 * outlet's own item holds: every row of such a style is an error row
 * (`outlet_item`), so the brand never gets half a style and the brand write
 * never refuses the batch. The rest go through `applyItemRows`.
 */
export function splitHeld(
  records: readonly ImportRecord[],
  held: ReadonlyMap<string, HeldCode>,
): { rows: ImportRecord[]; refused: RowOutcome[] } {
  const bad = new Map<string, HeldCode>();
  for (const r of records) {
    const h = heldBy(r, held);
    if (h) bad.set(styleKeyOf(r), h);
  }
  const rows = records.filter((r) => !bad.has(styleKeyOf(r)));
  const refused = records.flatMap((r) => {
    const h = bad.get(styleKeyOf(r));
    return h ? [outletItemRow(r, h)] : [];
  });
  return { rows, refused };
}

/**
 * ML-5: brand-level spreadsheet import (HQ › Catalogue › Import). The outlet
 * pipeline of RX-16 (`readImportTable` → `parseMapping` → `readRecords` →
 * `checkItemRows` → `applyItemRows`), items only, applied to the **brand**
 * draft inside `writeBrand` (brand row locked, `f:` codes, every member
 * outlet bumped). Rows of a style whose code an outlet already sells as its
 * own item are rows to fix (`outlet_item`: share it from that outlet, which
 * links every outlet's copy). No run row (runs are per business): a batch
 * is idempotent (the same rows again are skips), the client resumes with
 * `from`. Photos from image URLs aren't fetched at brand level.
 *
 * The caller (an HQ route) checked franchise-owner access and the RX-36
 * write gate; `franchiseId` comes only from it.
 */
@Injectable()
export class BrandItemsImportService {
  private readonly cache = new ImportTableCache();

  constructor(
    private readonly prisma: PrismaService,
    private readonly brand: BrandCatalogRepository,
    private readonly events: EventEmitter2,
  ) {}

  async inspect(
    file: UploadedImportFile | undefined,
    preset: ImportPreset | undefined,
    currency: Currency,
  ): Promise<ImportInspectResponseDto> {
    const { table } = await readImportTable(this.cache, file, 'items');
    const mapping = guessImportMapping(
      'items',
      table.headers,
      preset ?? 'luna',
    );
    return {
      entity: 'items',
      headers: table.headers,
      headerLine: table.headerLine,
      totalRows: table.rows.length,
      sample: table.rows.slice(0, 5).map((r) => r.cells),
      mapping,
      missing: missingRequiredFields('items', mapping),
      templates: [],
      resume: null,
      currency,
    };
  }

  private async records(file: UploadedImportFile | undefined, map: string) {
    const { table } = await readImportTable(this.cache, file, 'items');
    const mapping = parseMapping('items', map, table.headers.length);
    const records = readRecords('items', table.rows, mapping);
    checkItemRows(records);
    return { table, records };
  }

  /**
   * Codes member outlets (in the brand's currency) hold on their own live
   * items and variants. Franchise-wide by design, as the brand write's own
   * code check: `franchiseId` is an HQ route's, checked by the caller.
   */
  async heldCodes(
    db: Pick<Prisma.TransactionClient, '$queryRaw'>,
    franchiseId: FranchiseId,
  ): Promise<Map<string, HeldCode>> {
    const rows = await db.$queryRaw<HeldCode[]>`
      SELECT DISTINCT ON (lower(k.code)) lower(k.code) AS code,
             b.name AS outlet,
             COALESCE(i.name, vi.name, '') AS product
        FROM catalog_codes k
        JOIN catalogs c ON c.id = k.catalog_id
        JOIN businesses b ON b.id = c.business_id
        JOIN catalogs f ON f.franchise_id = b.franchise_id AND f.currency = b.currency
        LEFT JOIN catalog_items i ON k.target_kind = 'item'
             AND i.catalog_id = k.catalog_id AND i.id = k.target_id
        LEFT JOIN catalog_variants v ON k.target_kind = 'variant'
             AND v.catalog_id = k.catalog_id AND v.id = k.target_id
        LEFT JOIN catalog_items vi ON vi.catalog_id = v.catalog_id AND vi.id = v.item_id
       WHERE b.franchise_id = ${franchiseId} AND b.status <> 'deleted'
       ORDER BY lower(k.code), b.name`;
    return new Map(rows.map((r) => [r.code, r]));
  }

  private plan(
    menu: MenuData,
    records: readonly ImportRecord[],
    held: Map<string, HeldCode>,
  ) {
    const split = splitHeld(records, held);
    const result = applyItemRows(menu, split.rows, {
      newId: uuidv4,
      now: new Date().toISOString(),
      requiresKitchen: requiresKitchenByDefault(undefined),
    });
    return {
      result,
      outcomes: [...split.refused, ...result.outcomes].sort(
        (a, b) => a.line - b.line,
      ),
    };
  }

  async dryRun(
    franchiseId: FranchiseId,
    file: UploadedImportFile | undefined,
    mapping: string,
    currency: Currency,
  ): Promise<ImportDryRunResponseDto> {
    const started = Date.now();
    const { table, records } = await this.records(file, mapping);
    const { menu, held } = await TenantContext.runCrossTenant(async () => ({
      menu: menuDataOf(
        assembleMenu(
          await loadBrandCatalogRows(this.prisma, franchiseId, HEAD),
        ),
      ),
      held: await this.heldCodes(this.prisma, franchiseId),
    }));
    const { result, outcomes } = this.plan(
      structuredClone(menu),
      records,
      held,
    );
    return {
      entity: 'items',
      totalRows: table.rows.length,
      counts: countOutcomes(outcomes),
      rows: previewRows(outcomes),
      errors: errorRows(outcomes, table, IMPORT_LIMITS.maxErrorRows),
      totals: { categoriesCreated: result.categoriesCreated, images: 0 },
      notices: [],
      currency,
      tookMs: Date.now() - started,
    };
  }

  /** Write rows `from` … `from + batchRows` to the brand catalog. */
  async applyBatch(
    franchiseId: FranchiseId,
    file: UploadedImportFile | undefined,
    mapping: string,
    from: number,
  ): Promise<BrandImportBatchResponseDto> {
    const started = Date.now();
    const { table, records } = await this.records(file, mapping);
    const batch = records.slice(from, from + IMPORT_LIMITS.batchRows);
    const out = await this.writeBatch(franchiseId, batch);
    if (out.members.length) {
      const scopes = catalogScopesForSections(['categories', 'items']);
      for (const m of out.members) {
        emitCatalogChanged(this.events, m.businessId, m.revision, scopes);
      }
    }
    const nextRow = Math.min(from + batch.length, records.length);
    return {
      nextRow,
      totalRows: table.rows.length,
      done: nextRow >= records.length,
      counts: countOutcomes(out.outcomes),
      errors: errorRows(out.outcomes, table, IMPORT_LIMITS.batchRows),
      categoriesCreated: out.categoriesCreated,
      outletsUpdated: out.members.length,
      tookMs: Date.now() - started,
    };
  }

  /**
   * One batch in one brand write. L3: the brand row first (as the write
   * takes it), then the codes outlets hold. Outlet writes don't take the
   * brand row, so a code an outlet adds after that read can still refuse
   * the brand write (409 `CATALOG_ID_COLLISION` / `CATALOG_CODE_TAKEN`).
   * Review R3-3: only such a code collision is retried, once: the retry
   * reads the outlet's code as held, so that style comes back as
   * `outlet_item` rows naming the outlet and the code, and the rest of the
   * batch is written. Anything else (`CATALOG_VERSION_CONFLICT` included),
   * or a second collision, is thrown.
   */
  private async writeBatch(
    franchiseId: FranchiseId,
    batch: readonly ImportRecord[],
  ): Promise<BatchWrite> {
    try {
      return await this.writeOnce(franchiseId, batch);
    } catch (e) {
      const mapped = catalogWriteError(e);
      if (!isCodeCollision(mapped)) throw mapped;
    }
    try {
      return await this.writeOnce(franchiseId, batch);
    } catch (e) {
      throw catalogWriteError(e);
    }
  }

  private async writeOnce(
    franchiseId: FranchiseId,
    batch: readonly ImportRecord[],
  ): Promise<BatchWrite> {
    let outcomes: RowOutcome[] = [];
    let categoriesCreated = 0;
    const out = await TenantContext.runCrossTenant(() =>
      this.prisma.$transaction(async (tx) => {
        await this.brand.findBrandCatalog(franchiseId, tx, {
          lock: 'update',
        });
        const held = await this.heldCodes(tx, franchiseId);
        return this.brand.writeBrandInExistingTx(tx, franchiseId, (draft) => {
          const planned = this.plan(draft, batch, held);
          outcomes = planned.outcomes;
          categoriesCreated = planned.result.categoriesCreated;
          return touched(planned.result) ? planned.result : NO_CATALOG_CHANGE;
        });
      }, BRAND_IMPORT_TX),
    );
    return {
      outcomes,
      categoriesCreated,
      members: out.written ? out.members : [],
    };
  }
}

interface BatchWrite {
  outcomes: RowOutcome[];
  categoriesCreated: number;
  members: Array<{ businessId: string; revision: number }>;
}

/** The brand write refused a code or id a member outlet took meanwhile. */
const CODE_COLLISIONS = new Set(['CATALOG_ID_COLLISION', 'CATALOG_CODE_TAKEN']);
function isCodeCollision(e: unknown): boolean {
  if (!(e instanceof ConflictException)) return false;
  const body = e.getResponse() as { code?: unknown };
  return typeof body.code === 'string' && CODE_COLLISIONS.has(body.code);
}

const touched = (r: ApplyItemsResult) => r.touchedItemIds.length > 0;
