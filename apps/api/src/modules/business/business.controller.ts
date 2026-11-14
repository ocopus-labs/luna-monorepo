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
  Query,
  Req,
  Optional,
} from '@nestjs/common';
import type { Request } from 'express';
import { CapabilitiesService } from 'src/modules/capabilities';
import { ProductFlagsService } from 'src/modules/product-analytics';
import { requestDevice } from 'src/lib/auth/device-auth';
import { Session, Roles } from '@thallesp/nestjs-better-auth';
import { ApiBody, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { FEATURE_REGISTRY, isOwnerRole } from '@ocopus/domain';

/** OpenAPI body for the single-field feature toggles (`@Body('featureKey')`). */
const FEATURE_KEY_BODY = {
  schema: {
    type: 'object' as const,
    required: ['featureKey'],
    properties: {
      featureKey: {
        type: 'string' as const,
        // Plan-only features (full-analytics) have no switch.
        enum: FEATURE_REGISTRY.filter((f) => !f.planOnly).map((f) => f.slug),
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
  SwapFeaturesDto,
  BusinessContextResponseDto,
  BusinessListResponseDto,
} from './dto';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  AllowClosingBusiness,
  AllowInactiveBusiness,
  BusinessRoles,
  CurrentBusinessUser,
  Sanitize,
  UserSession,
  loadImpersonationState,
} from 'src/lib/common';
import { withoutSecrets } from 'src/lib/common/utils/business-settings.util';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { PrismaService } from 'src/modules/prisma';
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

/**
 * Role floors for the `/business/:businessId` mutations (PRD 16 §2), spelled
 * out as literals because `@BusinessRoles` and the capability generator need
 * them at decoration time.
 */
const IDENTITY_ROLES = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.SUPER_ADMIN,
] as const;
const SETTINGS_ROLES = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.SUPER_ADMIN,
] as const;
const LOGO_ROLES = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.SUPER_ADMIN,
] as const;

@Controller('business')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class BusinessController {
  private readonly logger = new Logger(BusinessController.name);

  constructor(
    private businessService: BusinessService,
    private prisma: PrismaService,
    private capabilities: CapabilitiesService,
    // Optional so specs that build the controller by hand keep working; the
    // app always has it (ProductAnalyticsModule is global).
    @Optional() private readonly productFlags?: ProductFlagsService,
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
      business: withoutSecrets(business),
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
    return { businesses: businesses.map(withoutSecrets) };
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
  /**
   * `:businessId` (not `:id`) so this is one OpenAPI path with the PATCH and
   * DELETE beside it. The guard resolves the membership; reads stay open on
   * a suspended business so the UI can show why.
   */
  @Get(':businessId')
  @AllowInactiveBusiness()
  async getById(
    @Param('businessId') id: string,
    @Session() session: UserSession,
  ) {
    const result = await this.businessService.findByIdWithAccess(
      session.user.id,
      id,
    );
    if (!result) {
      throw this.accessDenied(session);
    }

    return {
      business: withoutSecrets(result.business),
      userRole: result.role,
    };
  }

  /**
   * Get business context: business, the caller's role, and this business's
   * plan. `?include=capabilities` adds the caller's evaluated capability set
   * (perf PR 5, plan §2.1.5), which the tenant layout otherwise reads in a
   * second round trip that waits for this one.
   */
  @Get('slug/:slug/context')
  @ApiOkResponse({ type: BusinessContextResponseDto })
  @ApiQuery({ name: 'include', required: false, enum: ['capabilities'] })
  async getContext(
    @Param('slug') slug: string,
    @Session() session: UserSession,
    @Req() req: Request,
    @Query('include') include?: string,
  ): Promise<BusinessContextResponseDto> {
    const result = await this.businessService.getBusinessContext(
      session.user.id,
      slug,
    );
    if (!result) {
      throw this.accessDenied(session);
    }

    return {
      business: withoutSecrets(
        result.business,
      ) as unknown as BusinessContextResponseDto['business'],
      userRole: result.role,
      // Pricing v3 P3: the grant notice is the owners' (grandfather vs comp
      // and dates); other members get the slugs in `grants` only.
      billing: isOwnerRole(result.role)
        ? result.billing
        : { ...result.billing, endingGrants: [] },
      effectivePermissions: result.effectivePermissions,
      franchiseAccess: result.franchiseAccess,
      impersonation: await loadImpersonationState(
        this.prisma,
        session.session?.id,
      ),
      ...(include === 'capabilities' &&
        (await this.contextCapabilities(req, session, result.business.id))),
      ...(this.productFlags && {
        // From what this request already loaded: no extra read, and no
        // network (local evaluation, memoised 60 s per user and business).
        flags: await this.productFlags.forUser({
          userId: session.user.id,
          businessId: result.business.id,
          businessType: result.business.type,
          planTier: result.billing.tier.toLowerCase(),
          role: result.role,
        }),
      }),
    };
  }

  /**
   * The set `GET business/:businessId/capabilities` would answer, or nothing
   * when that endpoint would refuse before answering: a shared device
   * reaches only the business it was paired to (`BusinessAccessGuard`), so
   * the client falls back to that endpoint and gets its usual 403.
   */
  private async contextCapabilities(
    req: Request,
    session: UserSession,
    businessId: string,
  ): Promise<Pick<BusinessContextResponseDto, 'capabilities'> | undefined> {
    const device = requestDevice(req);
    if (device?.kind === 'shared' && device.businessId !== businessId)
      return undefined;
    const set = await this.capabilities.forUser(session.user.id, businessId);
    if (!set) return undefined;
    return {
      capabilities: {
        ...set,
        allowed: [...set.allowed],
        denied: { ...set.denied },
      },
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
      business: withoutSecrets(result.business),
      userRole: result.role,
    };
  }

  /**
   * Update the business identity (name, description, address, contact) or
   * its type. Owners only (PRD 16 §2).
   *
   * The param is `businessId` so `BusinessAccessGuard` resolves the
   * membership, refuses a suspended or deleted business and enforces
   * `@BusinessRoles` (403 ROLE_REQUIRED) — and the capability manifest sees
   * the role floor, so the web app hides the form instead of letting a
   * manager type into it (BE-SET-01). The URL is unchanged.
   */
  @Patch(':businessId')
  @BusinessRoles(...IDENTITY_ROLES)
  async update(
    @Param('businessId') id: string,
    @Body() dto: UpdateBusinessDto,
    @Session() session: UserSession,
  ) {
    const business = await this.businessService.update(
      id,
      dto,
      session.user.id,
    );
    return {
      message: 'Business updated successfully',
      business: withoutSecrets(business),
    };
  }

  /**
   * Update business settings: defaults, hours, payment methods, service
   * charge, palette. Owners and managers; the palette is owners only.
   * `expectedVersions` guards each section against a concurrent save
   * (409 SETTINGS_CONFLICT, BE-SET-02).
   */
  @Patch(':businessId/settings')
  @BusinessRoles(...SETTINGS_ROLES)
  async updateSettings(
    @Param('businessId') id: string,
    @Body() dto: UpdateBusinessSettingsDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    // Managers may edit settings, but the palette is the owner's choice.
    if (dto.palette !== undefined && !PALETTE_ROLES.includes(membership.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only an owner can change the colour palette.',
        details: { requiredRoles: PALETTE_ROLES },
      });
    }
    // RX-19: how much STAFF may hand back on a return is a money control
    // over the managers' own team, so it is the owner's to set.
    if (
      dto.staffReturnLimit !== undefined &&
      !PALETTE_ROLES.includes(membership.role)
    ) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only an owner can change the staff return limit.',
        details: { requiredRoles: PALETTE_ROLES },
      });
    }
    // CQ-3: whether cash needs an open drawer is a cash control over the
    // whole team (opting out lets cash land in no count), so it is the
    // owner's to set.
    if (
      dto.cashDrawerRequired !== undefined &&
      !PALETTE_ROLES.includes(membership.role)
    ) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only an owner can change whether cash needs an open drawer.',
        details: { requiredRoles: PALETTE_ROLES },
      });
    }
    // The guest privacy contact is published as the restaurant's (the guest
    // data fiduciary's) contact, so it is the owner's to set (PR-5).
    if (dto.privacy !== undefined && !PALETTE_ROLES.includes(membership.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only an owner can change the guest privacy contact.',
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
      business: withoutSecrets(business),
    };
  }

  /**
   * Update business logo (owners).
   */
  @Patch(':businessId/logo')
  @BusinessRoles(...LOGO_ROLES)
  async updateLogo(
    @Param('businessId') id: string,
    @Body() dto: UpdateBusinessLogoDto,
    @Session() session: UserSession,
  ) {
    const business = await this.businessService.updateLogo(
      id,
      dto.logo,
      session.user.id,
    );
    return {
      message: 'Logo updated successfully',
      business: withoutSecrets(business),
    };
  }

  /**
   * Close a business. Owners. It is refused everywhere at once, the exports
   * stay open for the closing period (compliance PR-3) and the owner can
   * cancel until `closingPurgeAfter`; then guest data is erased.
   */
  @Delete(':businessId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...IDENTITY_ROLES)
  async delete(
    @Param('businessId') id: string,
    @Session() session: UserSession,
  ) {
    const { closingPurgeAfter } = await this.businessService.delete(
      id,
      session.user.id,
    );
    return {
      message:
        'Business closed. You can export its data or cancel until the closing date.',
      closingPurgeAfter: closingPurgeAfter.toISOString(),
    };
  }

  /**
   * Cancel the closure of a business inside its closing period (compliance
   * PR-3). Owners, for a closure an owner started.
   */
  @Post(':businessId/restore')
  @HttpCode(HttpStatus.OK)
  @AllowClosingBusiness()
  @BusinessRoles(...IDENTITY_ROLES)
  async restore(
    @Param('businessId') id: string,
    @Session() session: UserSession,
  ) {
    await this.businessService.cancelClosing(id, session.user.id);
    return { message: 'Business restored' };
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
   * Swap one extra feature for another atomically (BE-25): both change or
   * neither does. For a FREE plan with every slot used.
   */
  @Post(':businessId/features/swap')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.SUPER_ADMIN,
  )
  async swapFeatures(
    @Param('businessId') businessId: string,
    @Body() dto: SwapFeaturesDto,
    @Session() session: UserSession,
  ) {
    return this.businessService.swapFeatures(
      businessId,
      session.user.id,
      dto.disable,
      dto.enable,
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
}
