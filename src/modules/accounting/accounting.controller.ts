import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  Res,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { AccountingService } from './accounting.service';
import {
  BusinessRoles,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CreateExportDto } from './dto';

@Controller('business/:businessId/accounting')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class AccountingController {
  private readonly logger = new Logger(AccountingController.name);

  constructor(private readonly accountingService: AccountingService) {}

  @Post('export')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.ACCOUNTANT,
  )
  async createExport(
    @Param('businessId') businessId: string,
    @Body() dto: CreateExportDto,
    @Session() session: UserSession,
  ) {
    const exportRecord = await this.accountingService.createExport(
      businessId,
      dto.provider,
      new Date(dto.startDate),
      new Date(dto.endDate),
      session.user.id,
    );

    return {
      message: 'Export generated successfully',
      export: {
        id: exportRecord.id,
        provider: exportRecord.provider,
        format: exportRecord.format,
        startDate: exportRecord.startDate,
        endDate: exportRecord.endDate,
        status: exportRecord.status,
        recordCount: exportRecord.recordCount,
        createdAt: exportRecord.createdAt,
      },
    };
  }

  @Get('exports')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.ACCOUNTANT,
  )
  async getExports(
    @Param('businessId') businessId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    const result = await this.accountingService.getExports(
      businessId,
      pagination.limit,
      pagination.offset,
    );

    return result;
  }

  @Get('exports/:id/download')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.ACCOUNTANT,
  )
  async downloadExport(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, mimeType, filename } =
      await this.accountingService.downloadExport(businessId, id);

    res.set({
      'Content-Type': mimeType,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length.toString(),
    });

    return res.send(buffer);
  }
}
