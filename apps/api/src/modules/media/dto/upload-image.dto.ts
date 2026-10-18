import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { IMAGE_PURPOSES, type ImagePurpose } from '../media.constants';

/**
 * The multipart form of `POST /uploads/images`. `file` is read by the file
 * interceptor, not the validation pipe; it is declared here for the contract.
 */
export class UploadImageDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'JPEG, PNG or WebP, at most 5 MB.',
  })
  file?: unknown;

  /**
   * What the image is for; sets the stored size. `avatar` (default) is fitted
   * within 512 px, `catalog` within 1600 px, `floor_plan` (a floor area's
   * background photo or blueprint) within 2400 px. Guest page covers have
   * their own business-scoped route (`POST …/storefront/cover`).
   */
  @ApiPropertyOptional({ enum: IMAGE_PURPOSES, default: 'avatar' })
  @IsOptional()
  @IsIn(IMAGE_PURPOSES)
  purpose?: ImagePurpose;
}

/** `POST /uploads/images` (201). */
export class UploadedImageResponseDto {
  /** HTTPS URL of the stored image; save it (e.g. Better Auth `update-user` `image`). */
  url: string;
  width?: number;
  height?: number;
}
