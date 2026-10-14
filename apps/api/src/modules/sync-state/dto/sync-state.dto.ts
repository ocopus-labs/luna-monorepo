import { ApiProperty } from '@nestjs/swagger';

export class SyncStateMenuDto {
  /** Catalog revision (BE-READ-02); 0 for a business with no menu yet. */
  revision: number;
  /** The last published version (`POST …/menu/publish`), e.g. 3.4. */
  publishedVersion: number;
}

export class SyncStateFloorDto {
  /** `layoutVersion` per floor area id. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  areas: Record<string, number>;
}

export class SyncStateStationsDto {
  /**
   * Changes when a kitchen station is added, edited or removed
   * (`<count>-<last updated ms>`). Opaque: compare for equality only.
   */
  version: string;
}

export class SyncStateCapabilitiesDto {
  /** The caller's capability set version (`GET …/capabilities` ETag). */
  hash: string;
}

export class SyncStateClientDto {
  /**
   * Oldest client build this API still serves (`CLIENT_MIN_VERSION`); a
   * cached shell older than this reloads. Null when unset.
   */
  @ApiProperty({ type: String, nullable: true })
  minVersion: string | null;
}

/**
 * BE-READ-01 (read-layer-brief §5.2): per-family versions, so a device back
 * from a blip refetches only what moved. Numbers and opaque strings only: no
 * names, no money, nothing per customer.
 */
export class SyncStateResponseDto {
  /** ISO timestamp; feeds the client's clock-skew estimate (§5.4). */
  serverTime: string;
  menu: SyncStateMenuDto;
  /** `settings.versions[section]` (BE-SET-02); a section never saved is absent. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  settings: Record<string, number>;
  floor: SyncStateFloorDto;
  stations: SyncStateStationsDto;
  capabilities: SyncStateCapabilitiesDto;
  client: SyncStateClientDto;
}
