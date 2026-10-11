/** Response shapes of the announcement routes (pa16 and the shells). */

export class AnnouncementCreatorDto {
  id: string;
  name: string | null;
}

export class AnnouncementTargetMetaResponseDto {
  planSlugs?: string[];
}

export class AnnouncementDto {
  id: string;
  title: string;
  content: string;
  /** info | warning | critical | maintenance */
  type: string;
  /** all | business_owners | staff | specific_plan */
  target: string;
  targetMeta: AnnouncementTargetMetaResponseDto | null;
  isActive: boolean;
  isPinned: boolean;
  publishAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  creator: AnnouncementCreatorDto | null;
  /** People who dismissed it (admin list only). */
  dismissals?: number;
}

export class AnnouncementListDto {
  data: AnnouncementDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back for the next page. */
  asOf: Date;
}

export class AnnouncementMutationDto {
  message: string;
  announcement: AnnouncementDto;
}

/** What a signed-in person sees: no author, no targeting internals. */
export class PublicAnnouncementDto {
  id: string;
  title: string;
  content: string;
  /** info | warning | critical | maintenance */
  type: string;
  isPinned: boolean;
  publishAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export class ActiveAnnouncementsDto {
  announcements: PublicAnnouncementDto[];
}
