import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';

export interface UploadResult {
  url: string;
  publicId: string;
  width?: number;
  height?: number;
}

@Injectable()
export class CloudinaryService {
  private readonly logger = new Logger(CloudinaryService.name);
  private isConfigured = false;
  private readonly configuredCloudName: string | null;

  constructor(private configService: ConfigService) {
    const cloudName = this.configService.get<string>('CLOUDINARY_CLOUD_NAME');
    this.configuredCloudName = cloudName || null;
    const apiKey = this.configService.get<string>('CLOUDINARY_API_KEY');
    const apiSecret = this.configService.get<string>('CLOUDINARY_API_SECRET');

    if (cloudName && apiKey && apiSecret) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
      });
      this.isConfigured = true;
      this.logger.log('Cloudinary configured successfully');
    } else {
      this.logger.warn(
        'Cloudinary not configured - missing environment variables',
      );
    }
  }

  private static readonly ALLOWED_MIME_TYPES = [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/svg+xml',
  ];

  // 5MB max for base64-encoded images (~6.67MB base64 string)
  private static readonly MAX_BASE64_LENGTH = 7 * 1024 * 1024;

  private validateImageData(imageData: string): void {
    if (!imageData.startsWith('data:')) {
      return; // URL, will be validated by Cloudinary
    }

    // Validate MIME type
    const mimeMatch = imageData.match(/^data:(image\/[a-z+]+);base64,/);
    if (!mimeMatch) {
      throw new BadRequestException(
        'Invalid image data: must be a base64-encoded image',
      );
    }

    const mimeType = mimeMatch[1];
    if (!CloudinaryService.ALLOWED_MIME_TYPES.includes(mimeType)) {
      throw new BadRequestException(
        `Unsupported image type: ${mimeType}. Allowed: ${CloudinaryService.ALLOWED_MIME_TYPES.join(', ')}`,
      );
    }

    // Validate size
    if (imageData.length > CloudinaryService.MAX_BASE64_LENGTH) {
      throw new BadRequestException('Image too large. Maximum size is 5MB.');
    }
  }

  async uploadImage(
    imageData: string,
    folder: string = 'business-logos',
  ): Promise<UploadResult> {
    this.assertConfigured();
    this.validateImageData(imageData);
    return this.upload(imageData, folder, 500);
  }

  /**
   * Upload raw image bytes whose type the caller has already verified from
   * the bytes themselves (see `MediaService`). Images larger than
   * `maxDimension` on either side are scaled down to fit; smaller ones are
   * left alone.
   */
  async uploadImageBuffer(
    buffer: Buffer,
    mimeType: string,
    options: { folder: string; maxDimension: number },
  ): Promise<UploadResult> {
    this.assertConfigured();
    const dataUri = `data:${mimeType};base64,${buffer.toString('base64')}`;
    return this.upload(dataUri, options.folder, options.maxDimension);
  }

  private assertConfigured(): void {
    if (!this.isConfigured) {
      throw new ServiceUnavailableException(
        'Image uploads are unavailable: the image service is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.',
      );
    }
  }

  private async upload(
    data: string,
    folder: string,
    maxDimension: number,
  ): Promise<UploadResult> {
    try {
      const result: UploadApiResponse = await cloudinary.uploader.upload(data, {
        folder,
        resource_type: 'image',
        transformation: [
          { width: maxDimension, height: maxDimension, crop: 'limit' },
          { quality: 'auto' },
          { fetch_format: 'auto' },
        ],
      });

      return {
        url: result.secure_url,
        publicId: result.public_id,
        width: result.width,
        height: result.height,
      };
    } catch (error) {
      this.logger.error('Error uploading to Cloudinary:', error);

      // 401/403 mean the credentials are wrong or the account's plan does not
      // include the Upload API (e.g. a Media Optimization-only account). That
      // is an operator problem, not a caller problem -- say so explicitly
      // rather than reporting a generic failure.
      const httpCode = (error as { http_code?: number })?.http_code;
      if (httpCode === 401 || httpCode === 403) {
        throw new ServiceUnavailableException(
          'Image upload rejected by the image service (authentication failed). Check the CLOUDINARY_* credentials and that the account has Upload API access.',
        );
      }

      throw new ServiceUnavailableException(
        'Failed to upload image. Please try again.',
      );
    }
  }

  async deleteImage(publicId: string): Promise<void> {
    if (!this.isConfigured) {
      this.logger.warn('Cloudinary not configured - skipping delete');
      return;
    }

    try {
      await cloudinary.uploader.destroy(publicId);
      this.logger.log(`Deleted image: ${publicId}`);
    } catch (error) {
      this.logger.error('Error deleting from Cloudinary:', error);
    }
  }

  /** The configured cloud, so callers can tell our asset URLs from others. */
  cloudName(): string | null {
    return this.configuredCloudName;
  }

  /** Whether uploads and deletes can reach Cloudinary at all. */
  isAvailable(): boolean {
    return this.isConfigured;
  }

  /**
   * Delete one asset and say whether it worked: resolves when Cloudinary
   * answers `ok` or `not found` (already gone), throws otherwise. Unlike
   * `deleteImage`, which swallows errors, this is for callers that must know
   * (account erasure, compliance PR-1).
   */
  async destroyImage(publicId: string): Promise<void> {
    this.assertConfigured();
    const res = (await cloudinary.uploader.destroy(publicId, {
      resource_type: 'image',
      invalidate: true,
    })) as { result?: string } | undefined;
    if (res?.result !== 'ok' && res?.result !== 'not found') {
      throw new ServiceUnavailableException(
        `Cloudinary did not delete the asset (${res?.result ?? 'no answer'}).`,
      );
    }
  }
}
