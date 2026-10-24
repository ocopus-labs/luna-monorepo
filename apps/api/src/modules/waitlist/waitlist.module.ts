import { Module } from '@nestjs/common';
import {
  WaitlistController,
  WaitlistPublicController,
  WaitlistTrackingController,
} from './waitlist.controller';
import { WaitlistService } from './waitlist.service';
import { WaitlistGateway } from './waitlist.gateway';
import { PrismaModule } from 'src/modules/prisma';
import { MCP_TOOL_PROVIDERS } from 'src/lib/packs/mcp-tools.port';
import { WaitlistMcpTools } from './mcp/waitlist.mcp-tools';

@Module({
  imports: [PrismaModule],
  controllers: [
    WaitlistController,
    WaitlistTrackingController,
    WaitlistPublicController,
  ],
  providers: [
    WaitlistService,
    WaitlistGateway,
    // BND-3b: the assistant's waitlist tools, found by the core MCP module.
    WaitlistMcpTools,
    { provide: MCP_TOOL_PROVIDERS, useExisting: WaitlistMcpTools },
  ],
  exports: [WaitlistService],
})
export class WaitlistModule {}
