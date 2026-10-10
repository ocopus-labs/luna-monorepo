import {
  Controller,
  Get,
  Param,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import { OptionalAuth, UserSession } from 'src/lib/common';
import { DisplayService } from './display.service';
import { DisplayQueueDto } from './dto';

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
   */
  @Get(':slug/queue')
  @OptionalAuth()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 60 },
  })
  async getDisplayQueue(
    @Param('slug') slug: string,
    @Session() session?: UserSession | null,
  ): Promise<DisplayQueueDto> {
    return this.displayService.getDisplayQueue(slug, session?.user?.id ?? null);
  }
}
