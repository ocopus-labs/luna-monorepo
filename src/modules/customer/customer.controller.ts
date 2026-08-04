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
  Res,
  HttpCode,
  HttpStatus,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { CustomerService } from './customer.service';
import { CreateCustomerDto, UpdateCustomerDto } from './dto';
import {
  BusinessRoles,
  generateCsv,
  HttpCacheTTL,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/**
 * Roles that may see a customer's personal data.
 *
 * STAFF is included deliberately and is not an oversight: the POS customer
 * picker looks a customer up by phone at the till, and STAFF can already create
 * and update them. A till that cannot find a regular is a till nobody uses.
 *
 * VIEWER and ACCOUNTANT are excluded just as deliberately. Neither holds any
 * customer permission in `roles.constants.ts` — VIEWER's list is
 * business/operations/catalog/inventory/scheduling reads plus `analytics:view`,
 * and ACCOUNTANT's is billing and expenses. Their read-only remit is the shape
 * of the business, not the names and phone numbers of the people in it.
 */
const CUSTOMER_PII_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

/**
 * Every endpoint on this controller requires a role, because the guard treats
 * an absent `@BusinessRoles` as "no restriction" and six reads here had none.
 *
 * That is what let a VIEWER — the role that exists to be harmless — list every
 * customer, look one up by phone, and read the insights panel, each of which
 * returns PII decrypted from AES-256-GCM on the way out. Any member of the
 * business could pull the whole customer book.
 *
 * The class-level decorator is the fix for the failure mode, not just for the
 * six endpoints: `getAllAndOverride([handler, class])` means a handler added
 * tomorrow inherits this floor and has to opt *out* deliberately. Forgetting
 * now denies rather than exposes.
 */
@Controller('business/:businessId/customers')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
@BusinessRoles(...CUSTOMER_PII_ROLES)
export class CustomerController {
  constructor(private readonly customerService: CustomerService) {}

  @Post()
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCustomerDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.customerService.create(businessId, dto, session.user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Get()
  async findAll(
    @Param('businessId') businessId: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('tags') tags?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    const parsedTags = tags ? tags.split(',').filter(Boolean) : undefined;

    return this.customerService.findAll(businessId, {
      search,
      status,
      tags: parsedTags,
      limit: pagination.limit,
      offset: pagination.offset,
    });
  }

  /**
   * Four counts and nothing else — total, active, inactive, new this month.
   * The only endpoint here with no personal data in its response, so it keeps
   * the analytics roles that could already reach it. Both hold
   * `analytics:view`, and a dashboard tile showing a customer count should not
   * need permission to read the customers.
   */
  @Get('stats')
  @BusinessRoles(
    ...CUSTOMER_PII_ROLES,
    USER_ROLES.VIEWER,
    USER_ROLES.ACCOUNTANT,
  )
  async getStats(@Param('businessId') businessId: string) {
    return this.customerService.getStats(businessId);
  }

  /**
   * Not grouped with `stats` despite reading like a sibling: the "top customers
   * by spending" section selects `c.name, c.phone` and decrypts the phone
   * before returning it. Aggregate framing, PII payload — so it inherits the
   * class default.
   */
  @Get('insights')
  @HttpCacheTTL(60)
  async getInsights(@Param('businessId') businessId: string) {
    return this.customerService.getCustomerInsights(businessId);
  }

  /**
   * Narrower than the class default on purpose: bulk extraction of the whole
   * customer book to a file is a different risk from looking one person up at
   * the till, so STAFF is left out.
   */
  @Get('export')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async exportCsv(
    @Param('businessId') businessId: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Res() res?: Response,
  ) {
    const customers = await this.customerService.exportCsv(businessId, {
      status,
      search,
    });

    const headers = [
      'Name',
      'Phone',
      'Email',
      'Status',
      'Tags',
      'Notes',
      'Created',
    ];
    const rows = customers.map((c) => [
      c.name,
      c.phone,
      c.email || '',
      c.status,
      c.tags.join('; '),
      c.notes || '',
      c.createdAt.toISOString().split('T')[0],
    ]);

    const csv = generateCsv(headers, rows);
    res.set({
      'Content-Type': 'text/csv',
      'Content-Disposition': `attachment; filename="customers-${new Date().toISOString().split('T')[0]}.csv"`,
    });
    return res.send(csv);
  }

  @Get('search/phone/:phone')
  async findByPhone(
    @Param('businessId') businessId: string,
    @Param('phone') phone: string,
  ) {
    return this.customerService.findByPhone(businessId, phone);
  }

  @Get(':customerId')
  async findById(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
  ) {
    return this.customerService.findById(businessId, customerId);
  }

  @Get(':customerId/orders')
  async findWithOrders(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
  ) {
    return this.customerService.findWithOrders(businessId, customerId);
  }

  @Patch(':customerId')
  async update(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
    @Body() dto: UpdateCustomerDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.customerService.update(
      businessId,
      customerId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
  }

  /** Same reasoning as `export`: destroying a record is not till work. */
  @Delete(':customerId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async delete(
    @Param('businessId') businessId: string,
    @Param('customerId') customerId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    return this.customerService.delete(
      businessId,
      customerId,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
  }
}
