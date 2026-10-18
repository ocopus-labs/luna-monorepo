import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
  HttpException,
} from '@nestjs/common';
import { of } from 'rxjs';
import { Readable } from 'stream';
import { ImageFileInterceptor } from './image-file.interceptor';
import { MAX_IMAGE_BYTES } from './media.constants';
import { MediaService, sniffImageType } from './media.service';

/** The rejection of `p`, typed for assertions; fails if `p` resolves. */
const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

/**
 * Shared image upload (BE-CAT-02). Proves the type is judged from the bytes
 * (a PNG-labelled SVG is refused), the 5 MB cap holds with a stable code both
 * in the service and while multer streams, and each purpose stores into its
 * own folder and size.
 */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x24, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const GIF = Buffer.from('GIF89a......');

function makeService() {
  const cloudinary = {
    uploadImageBuffer: jest.fn().mockResolvedValue({
      url: 'https://res.cloudinary.test/avatars/a.webp',
      publicId: 'avatars/a',
      width: 512,
      height: 512,
    }),
  };
  return { service: new MediaService(cloudinary as never), cloudinary };
}

const file = (buffer: Buffer, mimetype = 'image/png') => ({
  buffer,
  size: buffer.length,
  mimetype,
});

describe('sniffImageType', () => {
  it.each([
    ['JPEG', JPEG, 'image/jpeg'],
    ['PNG', PNG, 'image/png'],
    ['WebP', WEBP, 'image/webp'],
    ['SVG', SVG, null],
    ['GIF', GIF, null],
    ['empty', Buffer.alloc(0), null],
  ])('%s -> %s', (_name, buf, expected) => {
    expect(sniffImageType(buf)).toBe(expected);
  });
});

describe('MediaService.uploadImage', () => {
  it('stores an avatar fitted within 512 px and returns the URL', async () => {
    const { service, cloudinary } = makeService();

    const res = await service.uploadImage(file(JPEG, 'image/jpeg'));

    expect(cloudinary.uploadImageBuffer).toHaveBeenCalledWith(
      JPEG,
      'image/jpeg',
      { folder: 'avatars', maxDimension: 512 },
    );
    expect(res).toEqual({
      url: 'https://res.cloudinary.test/avatars/a.webp',
      width: 512,
      height: 512,
    });
  });

  it('stores a catalog image fitted within 1600 px', async () => {
    const { service, cloudinary } = makeService();

    await service.uploadImage(file(WEBP, 'image/webp'), 'catalog');

    expect(cloudinary.uploadImageBuffer).toHaveBeenCalledWith(
      WEBP,
      'image/webp',
      { folder: 'catalog-images', maxDimension: 1600 },
    );
  });

  it('uploadImageTo stores in the folder a business-scoped caller chose, with the same checks (GC1 cover)', async () => {
    const { service, cloudinary } = makeService();

    await service.uploadImageTo(file(WEBP, 'image/webp'), {
      folder: 'storefront-covers/r-1',
      maxDimension: 2400,
    });

    expect(cloudinary.uploadImageBuffer).toHaveBeenCalledWith(
      WEBP,
      'image/webp',
      { folder: 'storefront-covers/r-1', maxDimension: 2400 },
    );
    await expect(
      service.uploadImageTo(undefined, { folder: 'x', maxDimension: 1 }),
    ).rejects.toMatchObject({ response: { code: 'IMAGE_REQUIRED' } });
  });

  it('uses the sniffed type, not the declared one', async () => {
    const { service, cloudinary } = makeService();

    await service.uploadImage(file(PNG, 'image/jpeg'));

    expect(cloudinary.uploadImageBuffer).toHaveBeenCalledWith(
      PNG,
      'image/png',
      { folder: 'avatars', maxDimension: 512 },
    );
  });

  it('refuses an SVG declared as PNG with IMAGE_TYPE_NOT_ALLOWED', async () => {
    const { service, cloudinary } = makeService();

    const err = await rejectionOf(service.uploadImage(file(SVG, 'image/png')));

    expect(err).toBeInstanceOf(UnsupportedMediaTypeException);
    expect(err.getStatus()).toBe(415);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({ code: 'IMAGE_TYPE_NOT_ALLOWED' }),
    );
    expect(cloudinary.uploadImageBuffer).not.toHaveBeenCalled();
  });

  it('refuses a missing file with IMAGE_REQUIRED', async () => {
    const { service } = makeService();

    const err = await rejectionOf(service.uploadImage(undefined));

    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({ code: 'IMAGE_REQUIRED' }),
    );
  });

  it('refuses more than 5 MB with IMAGE_TOO_LARGE', async () => {
    const { service, cloudinary } = makeService();
    const big = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES)]);

    const err = await rejectionOf(service.uploadImage(file(big, 'image/jpeg')));

    expect(err).toBeInstanceOf(PayloadTooLargeException);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({ code: 'IMAGE_TOO_LARGE' }),
    );
    expect(cloudinary.uploadImageBuffer).not.toHaveBeenCalled();
  });

  it('accepts exactly 5 MB', async () => {
    const { service, cloudinary } = makeService();
    const edge = Buffer.concat([
      JPEG,
      Buffer.alloc(MAX_IMAGE_BYTES - JPEG.length),
    ]);

    await service.uploadImage(file(edge, 'image/jpeg'));

    expect(cloudinary.uploadImageBuffer).toHaveBeenCalled();
  });
});

describe('ImageFileInterceptor', () => {
  /** A multipart request multer can parse, carrying `size` bytes in `file`. */
  function multipartRequest(size: number) {
    const boundary = 'XBOUNDARY';
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
      ),
      Buffer.alloc(size, 1),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const req = Readable.from([body]) as Readable & Record<string, unknown>;
    req.headers = {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(body.length),
    };
    return req;
  }

  function context(req: unknown): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({}) }),
    } as unknown as ExecutionContext;
  }

  const next: CallHandler = { handle: () => of('ok') };

  it('re-throws multer’s size cap with the IMAGE_TOO_LARGE code', async () => {
    const interceptor = new ImageFileInterceptor();

    const err = await rejectionOf(
      interceptor.intercept(
        context(multipartRequest(MAX_IMAGE_BYTES + 1)),
        next,
      ),
    );

    expect(err).toBeInstanceOf(PayloadTooLargeException);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({
        code: 'IMAGE_TOO_LARGE',
        details: { maxBytes: MAX_IMAGE_BYTES },
      }),
    );
  });

  it('passes a file under the cap through to the handler', async () => {
    const interceptor = new ImageFileInterceptor();
    const req = multipartRequest(1024);

    await expect(
      interceptor.intercept(context(req), next),
    ).resolves.toBeDefined();
    expect((req.file as { size: number }).size).toBe(1024);
  });
});
