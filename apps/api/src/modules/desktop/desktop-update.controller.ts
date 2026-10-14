import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Res,
} from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import type { Response } from 'express';
import { DesktopUpdateDto } from './dto/desktop-update.dto';
import {
  DesktopUpdateService,
  isDesktopArch,
  isDesktopTarget,
  isVersion,
} from './desktop-update.service';

/**
 * `GET /api/v1/desktop/updates/:target/:arch/:version` (BE-TAURI-05,
 * tauri-offline-brief §3.12): the desktop app's updater asks here (Tauri
 * fills `{{target}}/{{arch}}/{{current_version}}`). 200 with the update, or
 * 204 when this install is current. Public and rate limited: it reveals only
 * what the download page would.
 */
@Controller('desktop')
export class DesktopUpdateController {
  constructor(private readonly updates: DesktopUpdateService) {}

  @Get('updates/:target/:arch/:version')
  @AllowAnonymous()
  @Throttle({ medium: { ttl: 10_000, limit: 10 } })
  @ApiOkResponse({ type: DesktopUpdateDto })
  @ApiNoContentResponse({ description: 'This install is up to date.' })
  latest(
    @Param('target') target: string,
    @Param('arch') arch: string,
    @Param('version') version: string,
    @Res({ passthrough: true }) res: Response,
  ): DesktopUpdateDto | undefined {
    if (
      !isDesktopTarget(target) ||
      !isDesktopArch(arch) ||
      !isVersion(version)
    ) {
      throw new BadRequestException('Unknown platform or version.');
    }
    res.setHeader('Cache-Control', 'no-cache');
    const update = this.updates.latest(target, arch, version);
    if (!update) {
      res.status(204);
      return undefined;
    }
    return update;
  }
}
