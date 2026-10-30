/** Campaign, segment and unsubscribe response shapes, for the OpenAPI document. */

export class CampaignExclusionCountsDto {
  noEmail: number;
  unsubscribed: number;
  noConsent: number;
  frequencyCap: number;
}

export class CampaignAudienceResponseDto {
  /** Customers who would get it now. */
  willReceive: number;
  /** Everyone in the audience before exclusions. */
  total: number;
  excluded: CampaignExclusionCountsDto;
  /** Today's email cap for the business, in business time. */
  dailyCap: number;
  sentToday: number;
  leftToday: number;
  /** The campaign's segment was deleted: it can't send. */
  segmentDeleted: boolean;
}

export class CampaignAudienceSnapshotDto {
  total: number;
  willReceive: number;
  excluded: CampaignExclusionCountsDto;
  segmentName: string | null;
  takenAt: string;
}

/** Recipient counts by status, from rows (never in-process counters). */
export class CampaignFiguresDto {
  recipients: number;
  pending: number;
  sending: number;
  sent: number;
  failed: number;
  /** Waiting to retry (the mail provider paused on quota). */
  deferred: number;
  /** Eligible when the audience was built but not at send time. */
  excludedAtSend: number;
  cancelled: number;
  failedProvider: number;
  failedUnavailable: number;
  failedUnknown: number;
  excludedNoConsent: number;
  excludedUnsubscribed: number;
  excludedNoEmail: number;
  excludedFrequencyCap: number;
  excludedInactive: number;
  /** Opens are not tracked at launch (CRM-FR-30). */
  opened: number | null;
}

export class CampaignSegmentRefDto {
  id: string;
  name: string;
}

export class CampaignViewDto {
  id: string;
  name: string;
  channel: string;
  /** draft | scheduled | sending | sent | partially_failed | failed | paused | cancelled */
  status: string;
  /** all | segment */
  audience: string;
  segment: CampaignSegmentRefDto | null;
  segmentDeleted: boolean;
  subject: string | null;
  body: string;
  /** The sender name fixed when it was sent or scheduled (null on a draft). */
  fromName: string | null;
  scheduledAt: Date | null;
  sentAt: Date | null;
  sendStartedAt: Date | null;
  sendFinishedAt: Date | null;
  /** FEATURE_DISABLED | CAMPAIGN_DAILY_CAP_REACHED | CAMPAIGN_OUTSIDE_SEND_WINDOW | MAIL_QUOTA_PAUSED */
  pausedReason: string | null;
  /** When an automatic pause lifts; null for a pause that needs Resume. */
  resumeAt: Date | null;
  audienceSnapshot: CampaignAudienceSnapshotDto | null;
  figures: CampaignFiguresDto;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class CampaignListResponseDto {
  campaigns: CampaignViewDto[];
}

/** Recipients who ordered again soon after the email (UI-4e funnel). */
export class CampaignReturnDto {
  /** The window after each recipient's email, in days (14). */
  days: number;
  /** Distinct recipients sent the email who ordered within `days` of it. */
  customers: number;
  /** Some windows are still open, so the figure can still grow. */
  open: boolean;
}

export class CampaignDetailResponseDto {
  campaign: CampaignViewDto;
  /** Business timezone the schedule and window are in. */
  timezone: string;
  /** Null until sending started. */
  cameBack: CampaignReturnDto | null;
}

export class CampaignSendResponseDto {
  campaign: CampaignViewDto;
  /** True when this was a replay of the same attempt key. */
  replayed: boolean;
}

export class CampaignDeletedResponseDto {
  message: string;
}

export class CampaignTestSendResponseDto {
  /** The signed-in user's own address, masked. */
  sentTo: string;
}

export class RenderedCampaignResponseDto {
  subject: string;
  html: string;
  text: string;
}

export class CampaignSendWindowViewDto {
  start: string;
  end: string;
}

export class CampaignFrequencyCapViewDto {
  count: number;
  days: number;
}

export class CampaignSettingsViewDto {
  sendWindow: CampaignSendWindowViewDto;
  frequencyCap: CampaignFrequencyCapViewDto;
  dailyCap: number;
  fromName: string | null;
  replyTo: string | null;
  postalAddress: string | null;
}

export class CampaignSettingsResponseDto {
  settings: CampaignSettingsViewDto;
  /** What a send uses: the business name and address when not set. */
  effectiveFromName: string;
  effectivePostalAddress: string | null;
  senderComplete: boolean;
  timezone: string;
}

export class SegmentRulesViewDto {
  minOrders?: number;
  minSpend?: number;
  lastVisitDays?: number;
  tags?: string[];
  status?: string;
  tierId?: string;
}

export class SegmentViewDto {
  id: string;
  name: string;
  rules: SegmentRulesViewDto;
  autoRefresh: boolean;
  customerCount: number;
  emailReachableCount: number;
  refreshedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  /** Draft campaigns using it (shown before delete). */
  draftCampaigns: number;
}

export class SegmentListResponseDto {
  segments: SegmentViewDto[];
}

export class SegmentDetailResponseDto {
  segment: SegmentViewDto;
}

export class SegmentMutationResponseDto {
  message: string;
  segment: SegmentViewDto;
}

export class SegmentDeletedResponseDto {
  message: string;
}

export class SegmentPreviewRowDto {
  id: string;
  name: string;
  /** `a•••@gmail.com`, or '' when there is no usable email. */
  emailMasked: string;
  /** `•••• 3210`. */
  phoneMasked: string;
  emailConsent: string | null;
}

export class SegmentPreviewResponseDto {
  count: number;
  emailReachable: number;
  customers: SegmentPreviewRowDto[];
}

export class UnsubscribeViewDto {
  businessName: string;
  logoUrl: string | null;
  /** Business brand accent (hex), to tint the page. */
  accent: string | null;
  /** The business's web palette (luna | ledger | graphite | stone), to paint the page. */
  palette: string;
  /** `a•••@gmail.com`, or '' when the customer has no email any more. */
  emailMasked: string;
  /** subscribed | unsubscribed */
  state: string;
  channel: string;
}

export class UnsubscribeResultDto {
  businessName: string;
  emailMasked: string;
  state: string;
  /** The link had been used already (or consent was already off). */
  alreadyUnsubscribed: boolean;
}
