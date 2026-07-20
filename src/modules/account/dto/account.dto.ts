import { IsEnum, IsOptional } from 'class-validator';
import { DASHBOARD_PERIODS, DashboardPeriod } from '../interfaces';

export class GetAccountDashboardDto {
  @IsEnum(DASHBOARD_PERIODS)
  @IsOptional()
  period?: DashboardPeriod;
}
