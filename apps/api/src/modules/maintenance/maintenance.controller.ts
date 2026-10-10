import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { MaintenanceService } from './maintenance.service';
import { MaintenanceStatusDto } from './dto/maintenance.dto';

/**
 * `GET /api/v1/maintenance` (platform-admin brief §10): public and exempt
 * from the maintenance guard, so the web's `/maintenance` page can show the
 * message and expected end, and poll for the end.
 */
@Controller('maintenance')
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Get()
  @AllowAnonymous()
  @ApiOkResponse({ type: MaintenanceStatusDto })
  async status(): Promise<MaintenanceStatusDto> {
    const s = await this.maintenance.getState();
    return { on: s.on, message: s.message, until: s.until };
  }
}
