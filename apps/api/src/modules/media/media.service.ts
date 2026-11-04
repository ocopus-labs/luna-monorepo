import {
  BadRequestException,
  Injectable,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { CloudinaryService } from 'src/lib/common/upload';
import {
  ALLOWED_IMAGE_TYPES,
  AllowedImageType,
  IMAGE_PURPOSE_CONFIG,
  ImagePurpose,
  MAX_IMAGE_BYTES,
} from './media.constants';

/** The part of a multer file the service reads. */
export interface UploadedImageFile {
  buffer: Buffer;
  size: number;
  mimetype?: string;
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/**
 * The image type from the file's leading bytes. The declared `Content-Type`
 * is the client's claim and is ignored: a renamed SVG or HTML file must not
 * be stored as an image.
 */
export function sniffImageType(
  buffer: Buffer,
  opts: { avif?: boolean } = {},
): AllowedImageType | 'image/avif' | null {
  if (
    opts.avif &&
    buffer.length >= 12 &&
    buffer.toString('ascii', 4, 8) === 'ftyp' &&
    /^avi[fs]$/.test(buffer.toString('ascii', 8, 12))
  ) {
    return 'image/avif';
  }
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

@Injectable()
export class MediaService {
  constructor(private readonly cloudinary: CloudinaryService) {}

  /**
   * Validate and store one image; returns its URL. Not business-scoped: the
   * URL grants nothing, and callers save it on their own records (the user's
   * `image`, a catalog item) through the endpoints that own those records.
   */
  async uploadImage(
    file: UploadedImageFile | undefined,
    purpose: ImagePurpose = 'avatar',
  ): Promise<{ url: string; width?: number; height?: number }> {
    return this.uploadImageTo(file, IMAGE_PURPOSE_CONFIG[purpose]);
  }

  /**
   * The same checks, into a folder the caller chose (a business-scoped
   * route that has already checked membership, e.g. the guest page cover).
   */
  async uploadImageTo(
    file: UploadedImageFile | undefined,
    target: { folder: string; maxDimension: number },
    /**
     * RX-16: a photo the import fetched from a URL may be AVIF and up to
     * 10 MB (Cloudinary resizes it to `maxDimension`). Uploads from a
     * device keep the 5 MB JPEG/PNG/WebP rule.
     */
    opts: { maxBytes?: number; avif?: boolean } = {},
  ): Promise<{ url: string; width?: number; height?: number }> {
    const maxBytes = opts.maxBytes ?? MAX_IMAGE_BYTES;
    if (!file?.buffer?.length) {
      throw new BadRequestException({
        code: 'IMAGE_REQUIRED',
        message: 'Attach the image as the multipart field "file".',
      });
    }
    if (file.size > maxBytes || file.buffer.length > maxBytes) {
      throw new PayloadTooLargeException({
        code: 'IMAGE_TOO_LARGE',
        message: `Image too large. The maximum is ${Math.round(maxBytes / (1024 * 1024))} MB.`,
        details: { maxBytes },
      });
    }
    const type = sniffImageType(file.buffer, { avif: opts.avif });
    if (!type) {
      throw new UnsupportedMediaTypeException({
        code: 'IMAGE_TYPE_NOT_ALLOWED',
        message: 'Upload a JPEG, PNG or WebP image.',
        details: { allowed: [...ALLOWED_IMAGE_TYPES] },
      });
    }

    const result = await this.cloudinary.uploadImageBuffer(
      file.buffer,
      type,
      target,
    );
    return { url: result.url, width: result.width, height: result.height };
  }
}
