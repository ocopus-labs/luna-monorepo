import { IsOptional, Matches } from 'class-validator';

/**
 * The admin console's chart reads (UI-4g): counts only, IST days. No
 * person or contact detail; a business appears only as a count.
 */

export class AdminDailyQueryDto {
  /** `YYYY-MM-DD` (IST), inclusive; default 29 days before `to`. */
  @IsOptional()
  // Inline, so the swagger plugin puts the pattern in the contract.
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  /** `YYYY-MM-DD` (IST), inclusive; default today; at most 366 days after `from`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

export class AdminDailyRowDto {
  /** IST calendar day, `YYYY-MM-DD`. */
  day: string;
  /** Platform audit log entries written that day. */
  auditEntries: number;
  /** Webhook deliveries received that day (every provider). */
  webhooksReceived: number;
  /** Of those, the ones that failed or need attention now. */
  webhooksFailed: number;
}

export class AdminDailyDto {
  asOf: Date;
  from: string;
  to: string;
  /** Every day of the range, oldest first, zeros included. */
  days: AdminDailyRowDto[];
}

export class AdminPlanMixRowDto {
  /** Plan slug (`free` for a business with no live subscription). */
  slug: string;
  name: string;
  businesses: number;
}

export class AdminStateMixRowDto {
  /** The state on the business address as written (a code or a name), or null. */
  state: string | null;
  businesses: number;
}

export class AdminFunnelDto {
  /** The cohort: businesses created in the last `days` days. */
  days: number;
  created: number;
  /** Made at least one invoiced sale. */
  firstSale: number;
  /** Of those with a sale, paying through the payment provider now (active or past due). */
  paying: number;
}

export class AdminPlatformMixDto {
  asOf: Date;
  /** Businesses (not deleted) by live plan, largest first. */
  byPlan: AdminPlanMixRowDto[];
  /** Businesses (not deleted) by address state, largest first. */
  byState: AdminStateMixRowDto[];
  funnel: AdminFunnelDto;
}
