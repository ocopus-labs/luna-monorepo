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

  constructor(private configService: ConfigService) {
    const cloudName = this.configService.get<string>('CLOUDINARY_CLOUD_NAME');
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
    if (!this.isConfigured) {
      throw new ServiceUnavailableException(
        'Image uploads are unavailable: the image service is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.',
      );
    }

    this.validateImageData(imageData);

    try {
      const result: UploadApiResponse = await cloudinary.uploader.upload(
        imageData,
        {
          folder,
          resource_type: 'image',
          transformation: [
            { width: 500, height: 500, crop: 'limit' },
            { quality: 'auto' },
            { fetch_format: 'auto' },
          ],
        },
      );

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
}
