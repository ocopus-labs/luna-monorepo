import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ApiNoContentResponse } from '@nestjs/swagger';
import { CLIENT_METRIC_BATCHES_PER_MINUTE } from '@ocopus/domain';
import { ActorThrottle } from 'src/lib/common';
import { ClientMetricsBatchDto } from './dto/client-metrics.dto';
import { TelemetryService } from './telemetry.service';

/**
 * BE-READ-04 (read-layer-brief §10.3, D-R16): `POST /telemetry/client`.
 * Any signed-in staff user (the global auth guard); not business-scoped and
 * nothing in the body names a business. Counted per user, so tills behind
 * one NAT address don't share a budget.
 */
@Controller('telemetry')
export class TelemetryController {
  constructor(private readonly telemetry: TelemetryService) {}

  @Post('client')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  @ActorThrottle({
    scope: 'telemetry',
    limits: {
      minute: { ttl: 60_000, limit: CLIENT_METRIC_BATCHES_PER_MINUTE },
    },
  })
  @ApiNoContentResponse({ description: 'Recorded as aggregates.' })
  record(@Body() batch: ClientMetricsBatchDto): void {
    this.telemetry.record(batch);
  }
}
