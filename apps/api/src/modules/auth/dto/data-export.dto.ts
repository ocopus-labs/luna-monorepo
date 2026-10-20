import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

/**
 * `POST /users/me/export/:id/download`. The emailed link's token travels in
 * the body, never the URL, so proxy, CDN and access logs can't capture it.
 */
export class DownloadDataExportDto {
  @ApiProperty({ description: 'The token from the emailed link' })
  @IsString()
  @Length(1, 128)
  token!: string;
}
