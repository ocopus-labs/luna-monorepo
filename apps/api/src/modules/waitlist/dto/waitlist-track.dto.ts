import type { BusinessPalette } from '@ocopus/domain';

/**
 * `GET /waitlist/track/:token` (BE-PUB-09), for the OpenAPI document only.
 * What describes the spot, never the guest: no name, phone or staff notes
 * (a spec pins the key set).
 */
export class WaitlistTrackEntryDto {
  /** waiting | notified | seated | cancelled | no_show */
  status: string;
  position: number;
  partySize: number;
  estimatedWaitMinutes: number | null;
  joinedAt: string;
  notifiedAt: string | null;
  seatedAt: string | null;
}

export class WaitlistTrackBusinessDto {
  name: string;
  slug: string;
  logo: string | null;
  palette: BusinessPalette;
  /** IANA zone for clock times; Asia/Kolkata when the stored zone is UTC or empty (D19). */
  timezone: string;
}

export class WaitlistTrackDto {
  entry: WaitlistTrackEntryDto;
  business: WaitlistTrackBusinessDto;
}
