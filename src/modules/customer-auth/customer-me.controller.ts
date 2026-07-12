import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Req,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';
import { EndCustomer } from '../../lib/common/decorators/end-customer.decorator';
import { CustomerMeService } from './customer-me.service';

@Controller('customer-auth/me')
@UseGuards(CustomerAuthGuard)
export class CustomerMeController {
  constructor(private readonly service: CustomerMeService) {}

  @Get()
  async profile(@EndCustomer() ec: { id: string }) {
    return this.service.getProfile(ec.id);
  }

  @Get('loyalty')
  async loyalty(@EndCustomer() ec: { id: string }) {
    return { loyalty: await this.service.getLoyalty(ec.id) };
  }

  @Get('orders')
  async orders(
    @EndCustomer() ec: { id: string },
    @Query('slug') slug?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limitStr?: string,
  ) {
    const limit = limitStr ? Number.parseInt(limitStr, 10) : undefined;
    return this.service.getOrders(ec.id, { slug, cursor, limit });
  }

  @Get('sessions')
  async sessions(
    @EndCustomer() ec: { id: string },
    @Req() req: Record<string, unknown>,
  ) {
    const session = req.endCustomerSession as { id?: string } | undefined;
    const currentSessionId = session?.id;
    return {
      sessions: await this.service.listSessions(ec.id, currentSessionId),
    };
  }

  @Post('sessions/:id/revoke')
  @HttpCode(200)
  @Throttle({ short: { ttl: 2000, limit: 3 } })
  async revokeSession(
    @EndCustomer() ec: { id: string },
    @Param('id') id: string,
  ) {
    return this.service.revokeSession(ec.id, id);
  }
}
