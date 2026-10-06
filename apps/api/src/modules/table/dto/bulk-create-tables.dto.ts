import { IsInt, IsOptional, Max, Min } from 'class-validator';

/** `POST /business/:businessId/tables/bulk`: numbered tables T<n>… */
export class BulkCreateTablesDto {
  /** How many tables to add (1–50). */
  @IsInt()
  @Min(1)
  @Max(50)
  count: number;

  /** Seats per table (1–50, default 4). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  defaultCapacity?: number;
}
