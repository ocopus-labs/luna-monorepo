import { Injectable } from '@nestjs/common';
import type {
  McpToolGroup,
  McpToolProvider,
} from 'src/lib/packs/mcp-tools.port';
import { WaitlistService } from '../waitlist.service';
import { registerWaitlistTools } from './waitlist.tools';

/**
 * The waitlist tools (BND-3b), registered under `MCP_TOOL_PROVIDERS` so the core MCP
 * module never imports this pack.
 */
@Injectable()
export class WaitlistMcpTools implements McpToolProvider {
  constructor(private readonly waitlistService: WaitlistService) {}

  readonly toolGroups: readonly McpToolGroup[] = [
    {
      scope: 'waitlist',
      register: (server, ctx) =>
        registerWaitlistTools(server, {
          ...ctx,
          waitlistService: this.waitlistService,
        }),
    },
  ];
}
