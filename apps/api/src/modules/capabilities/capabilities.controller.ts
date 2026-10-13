import {
  Controller,
  Get,
  Header,
  HttpStatus,
  Param,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AllowInactiveBusiness, CurrentBusinessUser } from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { CapabilitiesService } from './capabilities.service';
import {
  SetupCapabilitiesResponseDto,
  UiCapabilitiesResponseDto,
} from './dto/ui-capabilities.dto';

/**
 * BE-TAURI-01: what the caller may do in this business, as UI capability
 * ids (tauri-offline-brief §3.2). Every member may read their own set; the
 * routes behind each id still run every guard, so this only spares a client
 * from guessing.
 */
@Controller('business/:businessId/capabilities')
export class CapabilitiesController {
  constructor(private readonly capabilities: CapabilitiesService) {}

  /**
   * The evaluated set. Per user, so never stored by a shared or service-worker
   * cache (`private, no-store`); a client that keeps it (the native apps'
   * local store) revalidates with `If-None-Match` and gets a 304 while the
   * rules and its context are unchanged. A suspended or deleted business
   * still answers, with every business surface `business_blocked`.
   */
  @Get()
  @AllowInactiveBusiness()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: UiCapabilitiesResponseDto })
  async get(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<UiCapabilitiesResponseDto | undefined> {
    const set = await this.capabilities.forMember(businessId, member);
    const etag = `"${set.version}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Vary', 'Cookie, Authorization');
    if (req.headers['if-none-match'] === etag) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return {
      ...set,
      allowed: [...set.allowed],
      denied: { ...set.denied },
    };
  }

  /**
   * The setup wizard's controls (PRD 02 ONB-FR-12) for a business whose
   * setup isn't finished: which steps the caller may save. Evaluated here so
   * no client needs the capability manifest (TAURI-02). Per user, never
   * cached.
   */
  @Get('setup')
  @AllowInactiveBusiness()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: SetupCapabilitiesResponseDto })
  setup(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ): Promise<SetupCapabilitiesResponseDto> {
    return this.capabilities.setupForMember(businessId, member);
  }
}
