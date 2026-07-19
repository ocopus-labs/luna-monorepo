import { IsArray, IsOptional, IsString, IsUUID } from 'class-validator';

export class SyncMenuDto {
  /**
   * Restrict the sync to these locations. Omit to target every location in the
   * franchise. The service always re-scopes these ids by `franchiseId`, so a
   * business outside the franchise can never be reached.
   */
  @IsArray()
  @IsOptional()
  @IsString({ each: true })
  @IsUUID(undefined, { each: true })
  locationIds?: string[];
}
