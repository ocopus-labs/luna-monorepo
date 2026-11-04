import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, type ImportRun } from '@prisma/client';
import type { ImportEntity, ImportMapping } from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma';
import type { ImportTotals } from './importer';

/**
 * RX-16: an import run's row (`import_runs`): where the next batch starts
 * and the counts so far. A batch first **claims** the run (one statement:
 * only when it starts at `next_row` and no other batch holds a live
 * claim), so two tabs or a double click can't write the same rows twice;
 * then it advances the run and releases the claim. The row holds the
 * file's hash, the mapping and counts, never a cell.
 */

/** A claim outlives a stuck batch by this much, then another may take it. */
const CLAIM_MS = 3 * 60_000;

export interface RunCounts {
  create: number;
  update: number;
  skip: number;
  error: number;
  stockValue?: string;
  balance?: string;
  categoriesCreated?: number;
  images?: number;
}

export const ZERO_COUNTS: RunCounts = {
  create: 0,
  update: 0,
  skip: 0,
  error: 0,
};

const addMoney = (a?: string, b?: string) =>
  a === undefined && b === undefined
    ? undefined
    : new Prisma.Decimal(a ?? 0).add(b ?? 0).toFixed(2);

/** Counts and totals of two batches together. */
export function addCounts(
  a: RunCounts,
  b: RunCounts & ImportTotals,
): RunCounts {
  const out: RunCounts = {
    create: a.create + b.create,
    update: a.update + b.update,
    skip: a.skip + b.skip,
    error: a.error + b.error,
  };
  const stockValue = addMoney(a.stockValue, b.stockValue);
  const balance = addMoney(a.balance, b.balance);
  const categories = (a.categoriesCreated ?? 0) + (b.categoriesCreated ?? 0);
  const images = (a.images ?? 0) + (b.images ?? 0);
  if (stockValue !== undefined) out.stockValue = stockValue;
  if (balance !== undefined) out.balance = balance;
  if (categories) out.categoriesCreated = categories;
  if (images) out.images = images;
  return out;
}

/** The mapping in a stable form (key order), for the "same mapping" check. */
export function mappingKey(mapping: ImportMapping): string {
  return JSON.stringify(
    Object.keys(mapping)
      .sort()
      .map((k) => [k, mapping[k]]),
  );
}

export function countsOf(raw: unknown): RunCounts {
  const c = (raw ?? {}) as Partial<RunCounts>;
  return { ...ZERO_COUNTS, ...c };
}

export interface ClaimInput {
  businessId: string;
  entity: ImportEntity;
  fileHash: string;
  mapping: ImportMapping;
  options: { asOf: string };
  totalRows: number;
  userId: string;
  runId?: string;
  from: number;
}

const outOfStep = (nextRow: number) =>
  new ConflictException({
    code: 'IMPORT_OUT_OF_STEP',
    message:
      'This import is being written from another screen, or it already went past this row. Continue from where it stopped.',
    details: { nextRow },
  });

/** The run this batch continues: same kind, file, size and mapping. */
function sameFile(run: ImportRun, c: ClaimInput): boolean {
  const facts: Array<[unknown, unknown]> = [
    [run.entity, c.entity],
    [run.fileHash, c.fileHash],
    [run.totalRows, c.totalRows],
    [mappingKey(run.mapping as ImportMapping), mappingKey(c.mapping)],
  ];
  return facts.every(([a, b]) => a === b);
}

function startRun(prisma: PrismaService, c: ClaimInput, until: Date) {
  if (c.from !== 0) throw outOfStep(0);
  return prisma.importRun.create({
    data: {
      businessId: c.businessId,
      entity: c.entity,
      fileHash: c.fileHash,
      mapping: c.mapping as object,
      options: c.options as object,
      totalRows: c.totalRows,
      status: 'applying',
      claimedUntil: until,
      createdBy: c.userId,
    },
  });
}

async function runToContinue(
  prisma: PrismaService,
  c: ClaimInput,
  runId: string,
): Promise<ImportRun> {
  const run = await prisma.importRun.findFirst({
    where: { id: runId, businessId: c.businessId },
  });
  if (!run) {
    throw new NotFoundException({
      code: 'IMPORT_RUN_NOT_FOUND',
      message: 'That import isn’t on this business.',
    });
  }
  if (!sameFile(run, c)) {
    throw new ConflictException({
      code: 'IMPORT_FILE_CHANGED',
      message:
        'This isn’t the file or the column mapping this import started with. Start a new import.',
    });
  }
  return run;
}

/** Create the run (first batch) or claim it (a later one). */
export async function claimRun(
  prisma: PrismaService,
  c: ClaimInput,
): Promise<ImportRun> {
  const until = new Date(Date.now() + CLAIM_MS);
  if (!c.runId) return startRun(prisma, c, until);
  const run = await runToContinue(prisma, c, c.runId);
  const claimed = await prisma.importRun.updateMany({
    where: {
      id: run.id,
      businessId: c.businessId,
      nextRow: c.from,
      status: { not: 'done' },
      OR: [{ claimedUntil: null }, { claimedUntil: { lt: new Date() } }],
    },
    data: { status: 'applying', claimedUntil: until },
  });
  if (claimed.count !== 1) throw outOfStep(run.nextRow);
  return { ...run, status: 'applying', claimedUntil: until };
}

/** Advance the run past a written batch and release the claim. */
export async function advanceRun(
  prisma: PrismaService,
  run: ImportRun,
  nextRow: number,
  counts: RunCounts,
): Promise<ImportRun> {
  const done = nextRow >= run.totalRows;
  await prisma.importRun.updateMany({
    where: { id: run.id, businessId: run.businessId },
    data: {
      nextRow,
      counts: counts as object,
      status: done ? 'done' : 'paused',
      claimedUntil: null,
      ...(done && { finishedAt: new Date() }),
    },
  });
  return {
    ...run,
    nextRow,
    counts: counts as object,
    status: done ? 'done' : 'paused',
  };
}

/** Release a claim after a batch failed (nothing advanced). */
export async function releaseRun(
  prisma: PrismaService,
  run: ImportRun,
): Promise<void> {
  await prisma.importRun.updateMany({
    where: { id: run.id, businessId: run.businessId, status: 'applying' },
    data: { status: 'paused', claimedUntil: null },
  });
}

/** An unfinished run of this file, to offer "Continue". */
export function resumableRun(
  prisma: PrismaService,
  businessId: string,
  entity: ImportEntity,
  fileHash: string,
): Promise<ImportRun | null> {
  return prisma.importRun.findFirst({
    where: {
      businessId,
      entity,
      fileHash,
      status: { not: 'done' },
      nextRow: { gt: 0 },
    },
    orderBy: { createdAt: 'desc' },
  });
}
