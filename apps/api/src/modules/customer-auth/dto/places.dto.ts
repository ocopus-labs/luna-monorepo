/** One business the signed-in guest has ordered from (CX3, the customer hub). */
export class CustomerPlaceDto {
  /** The business id. */
  id: string;
  name: string;
  /** The guest page slug (`/<slug>` on the guest host). */
  slug: string;
  /** Logo URL, or null. */
  logo: string | null;
  /** The guest's most recent order there. */
  lastOrderAt: Date;
  /** How many orders the guest placed there. */
  orderCount: number;
}

/** `GET /customer-auth/me/places`: newest first, at most 50. */
export class CustomerPlacesResponseDto {
  places: CustomerPlaceDto[];
}
