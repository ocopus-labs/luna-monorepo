import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  addCounts,
  advanceRun,
  claimRun,
  mappingKey,
  type ClaimInput,
} from './import-runs';

interface Run {
  id: string;
  businessId: string;
  entity: string;
  fileHash: string;
  mapping: Record<string, number>;
  options: object;
  totalRows: number;
  nextRow: number;
  status: string;
  claimedUntil: Date | null;
  counts: object;
}

type Where = { id: string; businessId: string; nextRow?: number };

/** Whether the claim's conditional update would match this run now. */
function claimable(r: Run, where: Where): boolean {
  if (where.nextRow === undefined) return true;
  const free = !r.claimedUntil || r.claimedUntil.getTime() < Date.now();
  return free && r.nextRow === where.nextRow && r.status !== 'done';
}

/** `import_runs` in memory, with the claim's conditional update. */
function fakePrisma(runs: Run[]) {
  const find = (w: Where) =>
    runs.find((r) => r.id === w.id && r.businessId === w.businessId);
  return {
    importRun: {
      create: ({ data }: { data: Omit<Run, 'id' | 'nextRow' | 'counts'> }) => {
        const run: Run = {
          id: `r${runs.length + 1}`,
          nextRow: 0,
          counts: {},
          ...data,
        };
        runs.push(run);
        return Promise.resolve(run);
      },
      findFirst: ({ where }: { where: Where }) =>
        Promise.resolve(find(where) ?? null),
      updateMany: ({ where, data }: { where: Where; data: Partial<Run> }) => {
        const r = find(where);
        if (!r || !claimable(r, where)) return Promise.resolve({ count: 0 });
        Object.assign(r, data);
        return Promise.resolve({ count: 1 });
      },
    },
  };
}

const input = (over: Partial<ClaimInput> = {}): ClaimInput => ({
  businessId: 'b1',
  entity: 'stock',
  fileHash: 'h1',
  mapping: { sku: 0, quantity: 1 },
  options: { asOf: '2026-11-01' },
  totalRows: 1200,
  userId: 'u1',
  from: 0,
  ...over,
});

describe('import runs (RX-16 resumable batches)', () => {
  it('the first batch creates the run; the next claims it from where it stopped', async () => {
    const runs: Run[] = [];
    const db = fakePrisma(runs) as never;
    const run = await claimRun(db, input());
    expect(run).toMatchObject({ status: 'applying', nextRow: 0 });
    await advanceRun(db, run as never, 500, {
      create: 500,
      update: 0,
      skip: 0,
      error: 0,
    });
    expect(runs[0]).toMatchObject({
      nextRow: 500,
      status: 'paused',
      claimedUntil: null,
    });
    const again = await claimRun(db, input({ runId: run.id, from: 500 }));
    expect(again.status).toBe('applying');
    await advanceRun(db, again as never, 1200, {
      create: 1200,
      update: 0,
      skip: 0,
      error: 0,
    });
    expect(runs[0].status).toBe('done');
  });

  it('a batch out of step, or while another holds the claim, is a 409 with the next row', async () => {
    const runs: Run[] = [];
    const db = fakePrisma(runs) as never;
    const run = await claimRun(db, input());
    // The first batch still holds its claim: a second tab can't write.
    await expect(
      claimRun(db, input({ runId: run.id, from: 0 })),
    ).rejects.toMatchObject({
      response: { code: 'IMPORT_OUT_OF_STEP', details: { nextRow: 0 } },
    });
    await advanceRun(db, run as never, 500, {
      create: 500,
      update: 0,
      skip: 0,
      error: 0,
    });
    await expect(
      claimRun(db, input({ runId: run.id, from: 0 })),
    ).rejects.toBeInstanceOf(ConflictException);
    // A stuck claim expires.
    runs[0].claimedUntil = new Date(Date.now() - 1000);
    runs[0].status = 'applying';
    await expect(
      claimRun(db, input({ runId: run.id, from: 500 })),
    ).resolves.toMatchObject({ id: run.id });
    // A first batch can only start at 0.
    await expect(claimRun(db, input({ from: 500 }))).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('another file, mapping or business never continues a run', async () => {
    const runs: Run[] = [];
    const db = fakePrisma(runs) as never;
    const run = await claimRun(db, input());
    await advanceRun(db, run as never, 500, {
      create: 500,
      update: 0,
      skip: 0,
      error: 0,
    });
    await expect(
      claimRun(db, input({ runId: run.id, from: 500, fileHash: 'other' })),
    ).rejects.toMatchObject({
      response: { code: 'IMPORT_FILE_CHANGED' },
    });
    await expect(
      claimRun(
        db,
        input({ runId: run.id, from: 500, mapping: { sku: 1, quantity: 0 } }),
      ),
    ).rejects.toMatchObject({ response: { code: 'IMPORT_FILE_CHANGED' } });
    await expect(
      claimRun(db, input({ runId: run.id, from: 500, businessId: 'b2' })),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('counts and money add up exactly (decimal, not float)', () => {
    let c = { create: 0, update: 0, skip: 0, error: 0 };
    for (let i = 0; i < 3; i++) {
      c = addCounts(c, {
        create: 1,
        update: 0,
        skip: 0,
        error: 0,
        stockValue: '0.10',
        balance: '0.20',
      });
    }
    expect(c).toEqual({
      create: 3,
      update: 0,
      skip: 0,
      error: 0,
      stockValue: '0.30',
      balance: '0.60',
    });
    expect(mappingKey({ b: 1, a: 0 })).toBe(mappingKey({ a: 0, b: 1 }));
  });
});
