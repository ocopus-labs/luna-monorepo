import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ServiceUnavailableException } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { ImportImagesService } from './import-images.service';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 3),
]);

interface Task {
  id: string;
  businessId: string;
  itemId: string;
  urls: string[];
  status: string;
  errorCode: string | null;
  attempts: number;
  imageUrl: string | null;
  createdBy: string;
}

/** The task table in memory (findFirst / updateMany by id + business). */
function fakePrisma(tasks: Task[]) {
  const match = (w: { id: string; businessId: string }) =>
    tasks.find((t) => t.id === w.id && t.businessId === w.businessId);
  return {
    importImageTask: {
      findFirst: ({ where }: { where: { id: string; businessId: string } }) =>
        Promise.resolve(match(where) ?? null),
      updateMany: ({
        where,
        data,
      }: {
        where: { id: string; businessId: string };
        data: Record<string, unknown>;
      }) => {
        const t = match(where);
        if (!t) return Promise.resolve({ count: 0 });
        for (const [k, v] of Object.entries(data)) {
          if (k === 'attempts' && typeof v === 'object') t.attempts += 1;
          else (t as unknown as Record<string, unknown>)[k] = v;
        }
        return Promise.resolve({ count: 1 });
      },
    },
  };
}

describe('ImportImagesService.process (RX-16 image job retries)', () => {
  let server: http.Server;
  let port = 0;
  let hits = 0;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits++;
      if (req.url === '/ok.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(PNG);
      } else if (req.url === '/down') {
        res.writeHead(503);
        res.end();
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => (hits = 0));

  const u = (path: string, host = 'cdn.test') =>
    `http://${host}:${port}${path}`;
  const task = (over: Partial<Task> = {}): Task => ({
    id: 't1',
    businessId: 'b1',
    itemId: 'i1',
    urls: [u('/ok.png')],
    status: 'pending',
    errorCode: null,
    attempts: 0,
    imageUrl: null,
    createdBy: 'u1',
    ...over,
  });

  function setup(tasks: Task[], upload?: jest.Mock) {
    const media = {
      uploadImageTo:
        upload ??
        jest
          .fn()
          .mockResolvedValue({ url: 'https://res.cloudinary.test/x.png' }),
    };
    const menu = { updateItem: jest.fn().mockResolvedValue({}) };
    const svc = new ImportImagesService(
      fakePrisma(tasks) as never,
      media as never,
      menu as never,
    );
    svc.fetchOptions = {
      resolve: (h) =>
        Promise.resolve(h === 'cdn.test' ? ['127.0.0.1'] : ['192.168.0.10']),
      allowAddress: (ip) => ip === '127.0.0.1',
      allowPort: () => true,
      timeoutMs: 2_000,
    };
    return { svc, media, menu };
  }

  it('stores the photo and sets it on the item once', async () => {
    const t = task();
    const { svc, media, menu } = setup([t]);
    expect(await svc.process({ taskId: 't1', businessId: 'b1' }, 1, 3)).toBe(
      'done',
    );
    expect(t).toMatchObject({
      status: 'done',
      imageUrl: 'https://res.cloudinary.test/x.png',
      attempts: 1,
    });
    expect(media.uploadImageTo).toHaveBeenCalledWith(
      expect.objectContaining({ mimetype: 'image/png' }),
      expect.objectContaining({ folder: 'catalog-images' }),
      { maxBytes: 10 * 1024 * 1024, avif: true },
    );
    expect(menu.updateItem).toHaveBeenCalledWith(
      'b1',
      'i1',
      { image: 'https://res.cloudinary.test/x.png' },
      'u1',
    );
    // A duplicate or late job is a no-op.
    expect(await svc.process({ taskId: 't1', businessId: 'b1' }, 1, 3)).toBe(
      'skip',
    );
    expect(media.uploadImageTo).toHaveBeenCalledTimes(1);
  });

  it('a 5xx is retried, then fails on the last attempt without failing anything else', async () => {
    const t = task({ urls: [u('/down')] });
    const { svc } = setup([t]);
    await expect(
      svc.process({ taskId: 't1', businessId: 'b1' }, 1, 3),
    ).rejects.toThrow('retry: http_error');
    expect(t.status).toBe('pending');
    await expect(
      svc.process({ taskId: 't1', businessId: 'b1' }, 2, 3),
    ).rejects.toThrow('retry');
    expect(await svc.process({ taskId: 't1', businessId: 'b1' }, 3, 3)).toBe(
      'failed',
    );
    expect(t).toMatchObject({
      status: 'failed',
      errorCode: 'http_error',
      attempts: 3,
    });
  });

  it('a blocked address is not retried (UnrecoverableError) and records why', async () => {
    const t = task({ urls: [u('/ok.png', 'internal.test')] });
    const { svc, media } = setup([t]);
    await expect(
      svc.process({ taskId: 't1', businessId: 'b1' }, 1, 3),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(t).toMatchObject({ status: 'failed', errorCode: 'blocked_address' });
    expect(hits).toBe(0);
    expect(media.uploadImageTo).not.toHaveBeenCalled();
  });

  it('falls back to the next URL; an upload outage retries without fetching again once stored', async () => {
    const t = task({ urls: [u('/missing.png'), u('/ok.png')] });
    const upload = jest
      .fn()
      .mockRejectedValueOnce(
        new ServiceUnavailableException('image service down'),
      )
      .mockResolvedValue({ url: 'https://res.cloudinary.test/y.png' });
    const { svc, menu } = setup([t], upload);
    await expect(
      svc.process({ taskId: 't1', businessId: 'b1' }, 1, 3),
    ).rejects.toThrow('retry: upload_failed');
    expect(await svc.process({ taskId: 't1', businessId: 'b1' }, 2, 3)).toBe(
      'done',
    );
    expect(t.imageUrl).toBe('https://res.cloudinary.test/y.png');
    expect(menu.updateItem).toHaveBeenCalledTimes(1);

    // Stored but the item write failed: the retry only sets the photo.
    const t2 = task({
      id: 't2',
      imageUrl: 'https://res.cloudinary.test/z.png',
    });
    const s2 = setup([t2]);
    hits = 0;
    expect(await s2.svc.process({ taskId: 't2', businessId: 'b1' }, 2, 3)).toBe(
      'done',
    );
    expect(hits).toBe(0);
    expect(s2.media.uploadImageTo).not.toHaveBeenCalled();
  });

  it('a task of another business is never touched', async () => {
    const t = task({ businessId: 'b2' });
    const { svc, media } = setup([t]);
    expect(await svc.process({ taskId: 't1', businessId: 'b1' }, 1, 3)).toBe(
      'skip',
    );
    expect(media.uploadImageTo).not.toHaveBeenCalled();
    expect(t.status).toBe('pending');
  });
});
