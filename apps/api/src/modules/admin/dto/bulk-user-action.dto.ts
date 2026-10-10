import {
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  ArrayMaxSize,
  MaxLength,
} from 'class-validator';

export enum BulkUserAction {
  BAN = 'ban',
  UNBAN = 'unban',
}

export class BulkUserActionDto {
  /** User ids (Better Auth ids are not UUIDs). */
  @IsArray()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @ArrayMaxSize(50)
  ids: string[];

  @IsEnum(BulkUserAction)
  action: BulkUserAction;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
