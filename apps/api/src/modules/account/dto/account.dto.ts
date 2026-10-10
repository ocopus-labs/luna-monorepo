import { ImpersonationStateDto } from 'src/modules/business';
import { IsEnum, IsOptional } from 'class-validator';
import { DASHBOARD_PERIODS, DashboardPeriod } from '../interfaces';

export class GetAccountDashboardDto {
  @IsEnum(DASHBOARD_PERIODS)
  @IsOptional()
  period?: DashboardPeriod;
}

/** `GET /account/impersonation` (BE-08). */
export class ImpersonationStatusResponseDto {
  /** Null when the current session is not an impersonation session. */
  impersonation?: ImpersonationStateDto | null;
}

/** One support session on the caller's account (Security page, §9). */
export class SupportAccessSessionDto {
  id: string;
  /** First name of the support agent only. */
  supportAgent: string | null;
  startedAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  /** `read` or `write`. */
  mode: 'read' | 'write';
  reason: string | null;
  active: boolean;
}

/** `GET /account/support-access`. */
export class SupportAccessResponseDto {
  sessions: SupportAccessSessionDto[];
}
