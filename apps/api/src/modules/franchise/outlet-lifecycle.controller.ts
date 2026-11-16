import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import {
  ActorThrottle,
  BusinessRoles,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  AcceptJoinCodeDto,
  AcceptTransferDto,
  CreateJoinCodeDto,
  JoinCodeListResponseDto,
  JoinCodePreviewDto,
  JoinCodeResponseDto,
  JoinConsentResponseDto,
  OutletBrandResponseDto,
  OutletJoinedResponseDto,
  OutletLeftResponseDto,
  SetHqAccessDto,
  SetOutletHistoryDto,
  StartTransferDto,
  TransferAcceptedResponseDto,
  TransferConsentResponseDto,
  TransferPreviewDto,
  TransferStartedResponseDto,
} from './dto/outlet-lifecycle.dto';
import { OutletLifecycleService } from './outlet-lifecycle.service';

/**
 * Typing a code (join or transfer) is budgeted per person, across both
 * kinds and both steps (preview + accept), on top of a per-IP limit: about
 * 2^39 codes, 10 looks a minute and 40 an hour per person.
 */
export const CODE_THROTTLE = {
  scope: 'franchise-code',
  limits: {
    minute: { ttl: 60_000, limit: 10 },
    hour: { ttl: 3_600_000, limit: 40 },
  },
};
export const CODE_IP_THROTTLE = { default: { limit: 20, ttl: 60_000 } };

/**
 * RX-35 account-level routes: HQ join codes, and the two "redeem a code"
 * flows (a business owner joining a brand, a person accepting an outlet).
 * No `:businessId` here: the service checks the caller owns the business
 * they name, or is the account a transfer was issued to.
 */
@Controller('franchise')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class OutletLifecycleController {
  constructor(private readonly lifecycle: OutletLifecycleService) {}

  // ── Redeem (declared before the `:id` routes) ─────────────────────────

  /** What joining with this code means (the consent screen's data). */
  @Post('join/preview')
  @HttpCode(HttpStatus.OK)
  @Throttle(CODE_IP_THROTTLE)
  @ActorThrottle(CODE_THROTTLE)
  @ApiOperation({ summary: 'Preview a brand join code (consent)' })
  @ApiOkResponse({ type: JoinConsentResponseDto })
  async previewJoin(
    @Body() dto: JoinCodePreviewDto,
    @Session() session: UserSession,
  ): Promise<JoinConsentResponseDto> {
    return {
      consent: await this.lifecycle.previewJoin(session.user.id, dto.code),
    };
  }

  /** Join a brand with one of the caller's own businesses, as a franchisee. */
  @Post('join')
  @HttpCode(HttpStatus.OK)
  @Throttle(CODE_IP_THROTTLE)
  @ActorThrottle(CODE_THROTTLE)
  @ApiOperation({ summary: 'Join a brand with a code' })
  @ApiOkResponse({ type: OutletJoinedResponseDto })
  async acceptJoin(
    @Body() dto: AcceptJoinCodeDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<OutletJoinedResponseDto> {
    return {
      outlet: await this.lifecycle.acceptJoin(
        session.user.id,
        dto,
        req.headers,
      ),
    };
  }

  /** What accepting this outlet means (the new owner's consent screen). */
  @Post('transfers/preview')
  @HttpCode(HttpStatus.OK)
  @Throttle(CODE_IP_THROTTLE)
  @ActorThrottle(CODE_THROTTLE)
  @ApiOperation({ summary: 'Preview an outlet ownership transfer' })
  @ApiOkResponse({ type: TransferConsentResponseDto })
  async previewTransfer(
    @Body() dto: TransferPreviewDto,
    @Session() session: UserSession,
  ): Promise<TransferConsentResponseDto> {
    return {
      consent: await this.lifecycle.previewTransfer(session.user.id, dto.code),
    };
  }

  /** Become the outlet's owner. */
  @Post('transfers/accept')
  @HttpCode(HttpStatus.OK)
  @Throttle(CODE_IP_THROTTLE)
  @ActorThrottle(CODE_THROTTLE)
  @ApiOperation({ summary: 'Accept an outlet ownership transfer' })
  @ApiOkResponse({ type: TransferAcceptedResponseDto })
  async acceptTransfer(
    @Body() dto: AcceptTransferDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<TransferAcceptedResponseDto> {
    return {
      outlet: await this.lifecycle.acceptTransfer(
        session.user.id,
        dto,
        req.headers,
      ),
    };
  }

  // ── HQ: join codes (owners) ──────────────────────────────────────────

  @Post(':id/join-codes')
  @ApiOperation({ summary: 'Create a join code for a franchisee' })
  @ApiCreatedResponse({ type: JoinCodeResponseDto })
  async createJoinCode(
    @Param('id') id: string,
    @Body() dto: CreateJoinCodeDto,
    @Session() session: UserSession,
  ): Promise<JoinCodeResponseDto> {
    return {
      joinCode: await this.lifecycle.createJoinCode(id, session.user.id, {
        hqAccess: dto.hqAccess,
      }),
    };
  }

  @Get(':id/join-codes')
  @ApiOperation({ summary: "The brand's join codes" })
  @ApiOkResponse({ type: JoinCodeListResponseDto })
  async listJoinCodes(
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<JoinCodeListResponseDto> {
    return {
      joinCodes: await this.lifecycle.listJoinCodes(id, session.user.id),
    };
  }

  @Delete(':id/join-codes/:inviteId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke a join code' })
  async revokeJoinCode(
    @Param('id') id: string,
    @Param('inviteId') inviteId: string,
    @Session() session: UserSession,
  ): Promise<{ revoked: boolean }> {
    await this.lifecycle.revokeJoinCode(id, inviteId, session.user.id);
    return { revoked: true };
  }
}

/** Outlet Settings › Brand: read for managers up, change for the owner. */
const BRAND_READ_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];
/**
 * The guard lets owner-level roles through (FRANCHISE_OWNER outranks
 * BUSINESS_OWNER); the service then requires the business's *own* owner
 * (`OUTLET_OWNER_REQUIRED`), so HQ can never leave, transfer or change HQ
 * access for an outlet on its behalf.
 */
const BRAND_OWNER_ROLES = [
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
];

/** RX-35 outlet side: membership, HQ access, leave, ownership transfer. */
@Controller('business/:businessId/brand')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class OutletBrandController {
  constructor(private readonly lifecycle: OutletLifecycleService) {}

  @Get()
  @BusinessRoles(...BRAND_READ_ROLES)
  @ApiOperation({ summary: "The outlet's brand membership" })
  @ApiOkResponse({ type: OutletBrandResponseDto })
  async get(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<OutletBrandResponseDto> {
    return {
      brand: await this.lifecycle.getOutletBrand(businessId, session.user.id),
    };
  }

  @Patch('hq-access')
  @BusinessRoles(...BRAND_OWNER_ROLES)
  @ApiOperation({ summary: 'Change what HQ gets at this (franchisee) outlet' })
  @ApiOkResponse({ type: OutletBrandResponseDto })
  async setHqAccess(
    @Param('businessId') businessId: string,
    @Body() dto: SetHqAccessDto,
    @Session() session: UserSession,
  ): Promise<OutletBrandResponseDto> {
    return {
      brand: await this.lifecycle.setHqAccess(
        businessId,
        session.user.id,
        dto.hqAccess,
      ),
    };
  }

  @Patch('history')
  @BusinessRoles(...BRAND_OWNER_ROLES)
  @ApiOperation({
    summary:
      "Show HQ this outlet's history from before it joined (the brand owner's own business)",
  })
  @ApiOkResponse({ type: OutletBrandResponseDto })
  async setHistory(
    @Param('businessId') businessId: string,
    @Body() dto: SetOutletHistoryDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<OutletBrandResponseDto> {
    return {
      brand: await this.lifecycle.setHistory(
        businessId,
        session.user.id,
        dto,
        req.headers,
      ),
    };
  }

  @Post('leave')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...BRAND_OWNER_ROLES)
  @ApiOperation({ summary: 'Leave the brand' })
  @ApiOkResponse({ type: OutletLeftResponseDto })
  async leave(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<OutletLeftResponseDto> {
    return this.lifecycle.leave(businessId, session.user.id);
  }

  @Post('transfer')
  @BusinessRoles(...BRAND_OWNER_ROLES)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Start an ownership transfer of this outlet' })
  @ApiCreatedResponse({ type: TransferStartedResponseDto })
  async startTransfer(
    @Param('businessId') businessId: string,
    @Body() dto: StartTransferDto,
    @Session() session: UserSession,
  ): Promise<TransferStartedResponseDto> {
    return {
      transfer: await this.lifecycle.startTransfer(
        businessId,
        session.user.id,
        dto.email,
      ),
    };
  }

  @Delete('transfer')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...BRAND_OWNER_ROLES)
  @ApiOperation({ summary: 'Cancel the pending ownership transfer' })
  async cancelTransfer(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<{ cancelled: boolean }> {
    await this.lifecycle.cancelTransfer(businessId, session.user.id);
    return { cancelled: true };
  }
}
