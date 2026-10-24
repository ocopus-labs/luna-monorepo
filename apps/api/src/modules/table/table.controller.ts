import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  HttpCode,
  HttpStatus,
  Logger,
  UsePipes,
  ValidationPipe,
  NotFoundException,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { TableService } from './table.service';
import {
  CreateTableDto,
  UpdateTableDto,
  UpdateTableStatusDto,
  StartTableSessionDto,
  EndTableSessionDto,
  AddMaintenanceLogDto,
  BulkCreateTablesDto,
  TableEnvelopeDto,
  TableListResponseDto,
} from './dto';
import {
  BusinessRoles,
  CurrentBusinessUser,
  RequireBusinessFeature,
  type RequestBusinessUser,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { presentTable, presentTables } from 'src/lib/tables';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { TableStatus } from './interfaces';

@Controller('business/:businessId/tables')
@UsePipes(new ValidationPipe({ transform: true }))
@RequireBusinessFeature('tables')
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class TableController {
  private readonly logger = new Logger(TableController.name);

  constructor(private tableService: TableService) {}

  @Post()
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async create(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Body() dto: CreateTableDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const table = await this.tableService.create(
      businessId,
      dto,
      session.user.id,
    );

    return {
      message: 'Table created successfully',
      table: presentTable(table, member.role),
    };
  }

  @Post('bulk')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async bulkCreate(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Body() body: BulkCreateTablesDto,
    @Session() session: UserSession,
  ) {
    const tables = await this.tableService.bulkCreate(
      businessId,
      session.user.id,
      body.count,
      body.defaultCapacity,
    );

    return {
      message: `Created ${tables.length} tables successfully`,
      tables: presentTables(tables, member.role),
    };
  }

  // Not cached: a refetch straight after a write must see it (BE-46).
  @Get()
  @ApiOkResponse({ type: TableListResponseDto })
  async findAll(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Query('status') status: TableStatus | undefined,
    @Session() session: UserSession,
  ) {
    if (status) {
      const tables = await this.tableService.findByStatus(businessId, status);
      return { tables: presentTables(tables, member.role) };
    }

    const tables = await this.tableService.findAll(businessId);
    return { tables: presentTables(tables, member.role) };
  }

  @Get('stats')
  async getStats(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const stats = await this.tableService.getTableStats(businessId);
    return { stats };
  }

  @Get(':id')
  @ApiOkResponse({ type: TableEnvelopeDto })
  async findById(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const table = await this.tableService.findByIdOrFail(businessId, id);
    return { table: presentTable(table, member.role) };
  }

  @Get('number/:tableNumber')
  @ApiOkResponse({ type: TableEnvelopeDto })
  async findByTableNumber(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('tableNumber') tableNumber: string,
    @Session() session: UserSession,
  ) {
    const table = await this.tableService.findByTableNumber(
      businessId,
      tableNumber,
    );

    if (!table) {
      throw new NotFoundException('Table not found');
    }

    return { table: presentTable(table, member.role) };
  }

  /**
   * BE-OO-26: the 4-digit QR PIN of the table's current session, generated
   * now if the session has none. `pin` is null when the table isn't seated.
   * Staff only; the PIN is never on a public route.
   */
  @Get(':id/qr-pin')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async getQrPin(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.tableService.getQrPin(businessId, id);
  }

  /**
   * BE-OO-29: resume QR ordering on a table that three spam rejects paused
   * (`qrPausedAt`). MANAGER+, audited. Idempotent.
   */
  @Post(':id/qr/resume')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async resumeQr(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    const table = await this.tableService.resumeQrOrdering(
      businessId,
      id,
      session.user.id,
    );
    return {
      message: 'QR ordering resumed',
      table: presentTable(table, member.role),
    };
  }

  @Patch(':id')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async update(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('id') id: string,
    @Body() dto: UpdateTableDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const table = await this.tableService.update(
      businessId,
      id,
      dto,
      session.user.id,
    );

    return {
      message: 'Table updated successfully',
      table: presentTable(table, member.role),
    };
  }

  @Patch(':id/status')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async updateStatus(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('id') id: string,
    @Body() dto: UpdateTableStatusDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const table = await this.tableService.updateStatus(
      businessId,
      id,
      dto,
      session.user.id,
      member.role,
    );

    return {
      message: 'Table status updated successfully',
      table: presentTable(table, member.role),
    };
  }

  @Post(':id/session/start')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async startSession(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('id') id: string,
    @Body() dto: StartTableSessionDto,
    @Session() session: UserSession,
  ) {
    const table = await this.tableService.startSession(
      businessId,
      id,
      dto,
      session.user.id,
      session.user.name || 'Unknown',
    );

    return {
      message: 'Table session started',
      table: presentTable(table, member.role),
    };
  }

  @Post(':id/session/end')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async endSession(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('id') id: string,
    @Body() dto: EndTableSessionDto,
    @Session() session: UserSession,
  ) {
    const table = await this.tableService.endSession(
      businessId,
      id,
      session.user.id,
      { role: member.role, confirmUnpaid: dto.confirmUnpaid === true },
    );

    return {
      message: 'Table session ended',
      table: presentTable(table, member.role),
    };
  }

  @Post(':id/maintenance')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async addMaintenanceLog(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Param('id') id: string,
    @Body() dto: AddMaintenanceLogDto,
    @Session() session: UserSession,
  ) {
    const table = await this.tableService.addMaintenanceLog(
      businessId,
      id,
      dto,
      session.user.id,
      session.user.name || 'Unknown',
    );

    return {
      message: 'Maintenance log added',
      table: presentTable(table, member.role),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(USER_ROLES.RESTAURANT_OWNER, USER_ROLES.FRANCHISE_OWNER)
  async delete(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ) {
    await this.tableService.delete(businessId, id, session.user.id);

    return {
      message: 'Table deleted successfully',
    };
  }
}
