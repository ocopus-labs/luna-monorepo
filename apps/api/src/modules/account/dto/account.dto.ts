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
