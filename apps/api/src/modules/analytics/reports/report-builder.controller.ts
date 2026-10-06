import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ReportBuilderService } from './report-builder.service';
import { ReportQueryDto, SaveReportDto } from '../dto/report-builder.dto';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/analytics/reports')
@UsePipes(new ValidationPipe({ transform: true }))
@BusinessRoles(
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
)
export class ReportBuilderController {
  private readonly logger = new Logger(ReportBuilderController.name);

  constructor(private reportBuilderService: ReportBuilderService) {}

  @Get('dimensions')
  getDimensions() {
    return { dimensions: this.reportBuilderService.getDimensions() };
  }

  @Get('metrics')
  getMetrics() {
    return { metrics: this.reportBuilderService.getMetrics() };
  }

  @Post('query')
  async executeQuery(
    @Param('businessId') businessId: string,
    @Body() dto: ReportQueryDto,
    @Session() session: UserSession,
  ) {
    this.logger.log(
      `User ${session.user.id} executing custom report for business ${businessId}`,
    );
    const result = await this.reportBuilderService.executeQuery(
      businessId,
      dto,
    );
    return { result };
  }

  @Post('saved')
  async saveReport(
    @Param('businessId') businessId: string,
    @Body() dto: SaveReportDto,
    @Session() session: UserSession,
  ) {
    const report = await this.reportBuilderService.saveReport(
      businessId,
      dto,
      session.user.id,
    );
    return { report };
  }

  @Get('saved')
  async getSavedReports(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const reports = await this.reportBuilderService.getSavedReports(
      businessId,
      session.user.id,
    );
    return { reports };
  }

  @Get('saved/:reportId/run')
  async runSavedReport(
    @Param('businessId') businessId: string,
    @Param('reportId') reportId: string,
    @Session() session: UserSession,
  ) {
    this.logger.log(
      `User ${session.user.id} running saved report ${reportId} for business ${businessId}`,
    );
    return this.reportBuilderService.runSavedReport(businessId, reportId);
  }

  @Delete('saved/:reportId')
  async deleteSavedReport(
    @Param('businessId') businessId: string,
    @Param('reportId') reportId: string,
    @Session() session: UserSession,
  ) {
    return this.reportBuilderService.deleteSavedReport(
      businessId,
      reportId,
      session.user.id,
    );
  }
}
