import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  Logger,
  UsePipes,
  ValidationPipe,
  ForbiddenException,
  UseGuards,
} from '@nestjs/common';
import { Session, Roles } from '@thallesp/nestjs-better-auth';
import { ApiBody, ApiOkResponse } from '@nestjs/swagger';
import { FEATURE_REGISTRY } from '@ocopus/domain';

/** OpenAPI body for the single-field feature toggles (`@Body('featureKey')`). */
const FEATURE_KEY_BODY = {
  schema: {
    type: 'object' as const,
    required: ['featureKey'],
    properties: {
      featureKey: {
        type: 'string' as const,
        enum: FEATURE_REGISTRY.map((f) => f.slug),
      },
    },
  },
};
import { BusinessService } from './business.service';
import {
  CreateBusinessDto,
  UpdateBusinessDto,
  UpdateBusinessSettingsDto,
  UpdateBusinessLogoDto,
  BusinessContextResponseDto,
  BusinessListResponseDto,
} from './dto';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  AllowInactiveBusiness,
  BusinessRoles,
  Sanitize,
  UserSession,
  loadImpersonationState,
} from 'src/lib/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  BUSINESS_TYPES,
  BUSINESS_TYPE_CONFIG,
} from './config/business-types.config';

/** Who may change `settings.palette`. */
const PALETTE_ROLES: string[] = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.SUPER_ADMIN,
];

@Controller('business')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class BusinessController {
  private readonly logger = new Logger(BusinessController.name);

  constructor(
    private businessService: BusinessService,
    private prisma: PrismaService,
  ) {}

  /**
   * The 403 every "can't open this business" path returns. One code for a slug
   * that matches nothing and for a business the caller has no membership in,
   * so the response does not confirm that a business exists. A platform admin
   * with no membership gets a distinct code: they open businesses through
   * impersonation (PRD 00 §3.2).
   */
  private accessDenied(session: UserSession): ForbiddenException {
    if (session.user.role === USER_ROLES.SUPER_ADMIN) {
      return new ForbiddenException({
        code: 'ADMIN_IMPERSONATION_REQUIRED',
        message:
          'Platform admins open businesses through impersonation (Admin → Businesses).',
      });
    }
    return new ForbiddenException({
      code: 'BUSINESS_ACCESS_DENIED',
      message: 'Business not found or you do not have access',
    });
  }

  /**
   * Create a new business
   */
  @Post()
  async create(
    @Body() dto: CreateBusinessDto,
    @Session() session: UserSession,
  ) {
    const business = await this.businessService.create(dto, session.user.id);
    return {
      message: 'Business created successfully',
      business,
    };
  }

  /**
   * List all businesses the current user has access to
   */
  @Get()
  @ApiOkResponse({ type: BusinessListResponseDto })
  async listUserBusinesses(@Session() session: UserSession) {
    const businesses = await this.businessService.getUserBusinesses(
      session.user.id,
    );
    return { businesses };
  }

  /**
   * Get business types configuration
   */
  @Get('types')
  getBusinessTypes() {
    return {
      types: Object.entries(BUSINESS_TYPE_CONFIG).map(([key, config]) => ({
        value: key,
        ...config,
      })),
    };
  }

  /**
   * Get business by ID
   */
  @Get(':id')
  async getById(@Param('id') id: string, @Session() session: UserSession) {
    const result = await this.businessService.findByIdWithAccess(
      session.user.id,
      id,
    );
    if (!result) {
      throw this.accessDenied(session);
    }

    return {
      business: result.business,
      userRole: result.role,
    };
  }

  /**
   * Get business context: business + user role + owner subscription in one call
   */
  @Get('slug/:slug/context')
  @ApiOkResponse({ type: BusinessContextResponseDto })
  async getContext(
    @Param('slug') slug: string,
    @Session() session: UserSession,
  ): Promise<BusinessContextResponseDto> {
    const result = await this.businessService.getBusinessContext(
      session.user.id,
      slug,
    );
    if (!result) {
      throw this.accessDenied(session);
    }

    return {
      business:
        result.business as unknown as BusinessContextResponseDto['business'],
      userRole: result.role,
      subscription:
        result.subscription as BusinessContextResponseDto['subscription'],
      effectivePermissions: result.effectivePermissions,
      franchiseAccess: result.franchiseAccess,
      impersonation: await loadImpersonationState(
        this.prisma,
        session.session?.id,
      ),
    };
  }

  /**
   * Get business by slug
   */
  @Get('slug/:slug')
  async getBySlug(
    @Param('slug') slug: string,
    @Session() session: UserSession,
  ) {
    const result = await this.businessService.findBySlugWithAccess(
      session.user.id,
      slug,
    );
    if (!result) {
      throw this.accessDenied(session);
    }

    return {
      business: result.business,
      userRole: result.role,
    };
  }

  /**
   * Update business
   */
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateBusinessDto,
    @Session() session: UserSession,
  ) {
    await this.validateBusinessAccess(session.user.id, id, [
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.FRANCHISE_OWNER,
      USER_ROLES.SUPER_ADMIN,
    ]);

    const business = await this.businessService.update(
      id,
      dto,
      session.user.id,
    );
    return {
      message: 'Business updated successfully',
      business,
    };
  }

  /**
   * Update business settings
   */
  @Patch(':id/settings')
  async updateSettings(
    @Param('id') id: string,
    @Body() dto: UpdateBusinessSettingsDto,
    @Session() session: UserSession,
  ) {
    const role = await this.validateBusinessAccess(session.user.id, id, [
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.FRANCHISE_OWNER,
      USER_ROLES.MANAGER,
    ]);
    // Managers may edit settings, but the palette is the owner's choice.
    if (dto.palette !== undefined && !PALETTE_ROLES.includes(role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only an owner can change the colour palette.',
        details: { requiredRoles: PALETTE_ROLES },
      });
    }

    const business = await this.businessService.updateSettings(
      id,
      dto,
      session.user.id,
    );
    return {
      message: 'Settings updated successfully',
      business,
    };
  }

  /**
   * Update business logo
   */
  @Patch(':id/logo')
  async updateLogo(
    @Param('id') id: string,
    @Body() dto: UpdateBusinessLogoDto,
    @Session() session: UserSession,
  ) {
    await this.validateBusinessAccess(session.user.id, id, [
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.FRANCHISE_OWNER,
    ]);

    const business = await this.businessService.updateLogo(
      id,
      dto.logo,
      session.user.id,
    );
    return {
      message: 'Logo updated successfully',
      business,
    };
  }

  /**
   * Delete business (soft delete)
   */
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  async delete(@Param('id') id: string, @Session() session: UserSession) {
    await this.validateBusinessAccess(session.user.id, id, [
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.FRANCHISE_OWNER,
      USER_ROLES.SUPER_ADMIN,
    ]);

    await this.businessService.delete(id, session.user.id);
    return {
      message: 'Business deleted successfully',
    };
  }

  /**
   * Get enabled features, available features, and slot info for a business
   */
  @Get(':businessId/features')
  @AllowInactiveBusiness()
  async getFeatures(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    return this.businessService.getFeatures(businessId);
  }

  /**
   * Enable a feature for a business
   */
  @Post(':businessId/features/enable')
  @ApiBody(FEATURE_KEY_BODY)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.SUPER_ADMIN,
  )
  async enableFeature(
    @Param('businessId') businessId: string,
    @Body('featureKey') featureKey: string,
    @Session() session: UserSession,
  ) {
    return this.businessService.enableFeature(
      businessId,
      session.user.id,
      featureKey,
    );
  }

  /**
   * Disable a feature for a business
   */
  @Post(':businessId/features/disable')
  @ApiBody(FEATURE_KEY_BODY)
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.SUPER_ADMIN,
  )
  async disableFeature(
    @Param('businessId') businessId: string,
    @Body('featureKey') featureKey: string,
    @Session() session: UserSession,
  ) {
    return this.businessService.disableFeature(
      businessId,
      session.user.id,
      featureKey,
    );
  }

  /**
   * Preview feature changes when switching business type
   */
  @Post(':businessId/features/preview-type-change')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['newType'],
      properties: {
        newType: { type: 'string', enum: Object.values(BUSINESS_TYPES) },
      },
    },
  })
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.SUPER_ADMIN,
  )
  async previewTypeChange(
    @Param('businessId') businessId: string,
    @Body('newType') newType: string,
  ) {
    return this.businessService.previewTypeChange(businessId, newType);
  }

  /**
   * Helper to validate business access with role check
   */
  private async validateBusinessAccess(
    userId: string,
    businessId: string,
    allowedRoles: string[],
  ): Promise<string> {
    const result = await this.businessService.findByIdWithAccess(
      userId,
      businessId,
    );
    if (!result) {
      throw new ForbiddenException({
        code: 'BUSINESS_ACCESS_DENIED',
        message: 'You do not have access to this business',
      });
    }

    // These `/business/:id` mutations sit outside BusinessAccessGuard (the
    // param is `id`, not `businessId`), so they repeat its status check. Reads
    // (`GET /business/:id`, slug, context) stay open so the UI can show why.
    if (result.business.status === 'suspended') {
      throw new ForbiddenException({
        code: 'BUSINESS_SUSPENDED',
        message:
          'This business has been suspended. Contact support to restore access.',
      });
    }
    if (result.business.status === 'deleted') {
      throw new ForbiddenException({
        code: 'BUSINESS_DELETED',
        message: 'This business has been deleted.',
      });
    }

    if (!allowedRoles.includes(result.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'You do not have permission to perform this action',
        details: { requiredRoles: allowedRoles },
      });
    }
    return result.role;
  }
}
