import { IsOptional, IsString, ValidateIf } from 'class-validator';

/**
 * `PUT …/kitchen-stations/routes/:categoryId`: the one station a category's
 * items go to, or `null` for none (the main kitchen screen). Moves it off any
 * other station in the same write, since a category belongs to one station.
 */
export class RouteCategoryDto {
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsString()
  stationId?: string | null;
}

export class CategoryRouteResponseDto {
  message: string;
  categoryId: string;
  /** The station the category now routes to, or null for none. */
  stationId: string | null;
}
