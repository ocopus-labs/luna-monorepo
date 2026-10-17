import {
  Controller,
  Get,
  Param,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { GuestContactInterceptor } from 'src/lib/common';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  ipParamAndDeviceTracker,
  OptionalAuth,
  UserSession,
} from 'src/lib/common';

import { DisplayService } from './display.service';
import { DisplayQueueDto } from './dto';

/**
 * The header a public board sends with its random per-device id (persisted
 * in the TV's localStorage). Not a credential: it only splits the throttle.
 */
export const BOARD_DEVICE_HEADER = 'x-board-device';

/** Board limits count per client IP + slug + board device (see the route). */
const perBoard = ipParamAndDeviceTracker('slug', BOARD_DEVICE_HEADER);

@UseInterceptors(GuestContactInterceptor)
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
   * Those limits count per client IP, slug **and** board device (the
   * `x-board-device` header), not per IP alone: a food court's boards for
   * different restaurants behind one NAT address don't trip each other's
   * limit, and neither do two TVs of the same restaurant. A missing or
   * malformed device id counts per IP + slug. The global `long` tier
   * (300/min per IP) still applies as the outer bound.
   */
  @Get(':slug/queue')
  @OptionalAuth()
  @Throttle({
    short: { ttl: 2000, limit: 5, getTracker: perBoard },
    medium: { ttl: 60000, limit: 60, getTracker: perBoard },
  })
  async getDisplayQueue(
    @Param('slug') slug: string,
    @Session() session?: UserSession | null,
  ): Promise<DisplayQueueDto> {
    return this.displayService.getDisplayQueue(slug, session?.user?.id ?? null);
  }
}
