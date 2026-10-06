import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiPayloadTooLargeResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UploadImageDto, UploadedImageResponseDto } from './dto';
import { ImageFileInterceptor } from './image-file.interceptor';
import { MediaService, UploadedImageFile } from './media.service';

/**
 * Shared image upload (BE-CAT-02): the profile photo now, catalog images
 * next. Any signed-in user (global `AuthGuard`). Not business-scoped, so it
 * has no `:businessId` and the business guards don't apply.
 */
@Controller('uploads')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class MediaController {
  constructor(private readonly mediaService: MediaService) {}

  @Post('images')
  @HttpCode(HttpStatus.CREATED)
  // Each upload is a paid round trip to the image host: 10 a minute per client.
  @Throttle({ long: { ttl: 60000, limit: 10 } })
  @UseInterceptors(ImageFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: UploadImageDto })
  @ApiCreatedResponse({ type: UploadedImageResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'IMAGE_TOO_LARGE (over 5 MB)' })
  @ApiUnsupportedMediaTypeResponse({
    description: 'IMAGE_TYPE_NOT_ALLOWED (not JPEG, PNG or WebP)',
  })
  async uploadImage(
    @UploadedFile() file: UploadedImageFile | undefined,
    @Body() body: UploadImageDto,
  ): Promise<UploadedImageResponseDto> {
    return this.mediaService.uploadImage(file, body.purpose);
  }
}
