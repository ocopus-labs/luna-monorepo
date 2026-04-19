import {
  Controller,
  Get,
  Param,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous } from 'src/lib/common';
import { DisplayService } from './display.service';

@Controller('display')
@UsePipes(new ValidationPipe({ transform: true }))
export class DisplayController {
  constructor(private readonly displayService: DisplayService) {}

  @Get(':slug/queue')
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 5 },
    medium: { ttl: 60000, limit: 60 },
  })
  async getDisplayQueue(@Param('slug') slug: string) {
    return this.displayService.getDisplayQueue(slug);
  }
}
