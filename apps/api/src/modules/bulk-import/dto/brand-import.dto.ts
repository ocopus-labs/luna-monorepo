import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { IMPORT_PRESETS, type ImportPreset } from '@ocopus/domain';
import { ImportCountsDto, ImportErrorRowDto } from './bulk-import.dto';

/** ML-5: `POST /franchise/:id/catalog/import/inspect` (multipart: `file` + these). */
export class BrandImportInspectFormDto {
  @ApiProperty({ type: 'string', format: 'binary' })
  file: unknown;

  @ApiProperty({ enum: IMPORT_PRESETS, required: false })
  @IsOptional()
  @IsIn(IMPORT_PRESETS)
  preset?: ImportPreset;
}

/** `…/import/dry-run` and `…/import/apply`. */
export class BrandImportRunFormDto extends BrandImportInspectFormDto {
  /** JSON object: field key → column index (0-based). */
  @ApiProperty({ example: '{"name":1,"price":6}' })
  @IsString()
  @MaxLength(4000)
  mapping: string;
}

export class BrandImportApplyFormDto extends BrandImportRunFormDto {
  /** The first data row (0-based) of this batch: the last batch's `nextRow`. */
  @ApiProperty({ required: false, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  from?: number;
}

export class BrandImportBatchResponseDto {
  /** Where the next batch starts. */
  nextRow: number;
  totalRows: number;
  done: boolean;
  @ApiProperty({ type: ImportCountsDto })
  counts: ImportCountsDto;
  /** This batch's rows to fix, with their cells. */
  @ApiProperty({ type: [ImportErrorRowDto] })
  errors: ImportErrorRowDto[];
  categoriesCreated: number;
  /** Member outlets whose menu this batch moved. */
  outletsUpdated: number;
  tookMs: number;
}
