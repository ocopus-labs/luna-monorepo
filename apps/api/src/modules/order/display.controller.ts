import {
  Controller,
  Get,
  Param,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import { ipAndParamTracker, OptionalAuth, UserSession } from 'src/lib/common';

import { DisplayService } from './display.service';
import { DisplayQueueDto } from './dto';

/** Board limits count per client IP + slug (see the route). */
const perIpAndSlug = ipAndParamTracker('slug');

@Controller('display')
@UsePipes(new ValidationPipe({ transform: true }))
export class DisplayController {
  constructor(private readonly displayService: DisplayService) {}

  /**
   * The order board feed (`/display/:slug`, the staff hall board). Optional
   * session: a member of the business always gets the staff feed; anyone
   * else only when the business turned the public board on (BE-PUB-01), and
   * then with the ready window applied (BE-PUB-03). 5/2 s · 60/min: a board
   * makes at most one call per coalesced ping plus its poll (BE-PUB-05).
   *
   * Those limits count per client IP **and** slug, not per IP alone, so a
   * food court's boards for different restaurants behind one NAT address
   * don't trip each other's limit. The global `long` tier (300/min per IP)
   * still applies as the outer bound.
   */
  @Get(':slug/queue')
  @OptionalAuth()
  @Throttle({
    short: { ttl: 2000, limit: 5, getTracker: perIpAndSlug },
    medium: { ttl: 60000, limit: 60, getTracker: perIpAndSlug },
  })
  async getDisplayQueue(
    @Param('slug') slug: string,
    @Session() session?: UserSession | null,
  ): Promise<DisplayQueueDto> {
    return this.displayService.getDisplayQueue(slug, session?.user?.id ?? null);
  }
}
