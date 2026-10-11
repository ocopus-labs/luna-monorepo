import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { AiModule } from 'src/modules/ai';
import { McpModule } from 'src/modules/mcp';
import { AgentController } from './agent.controller';
import { AgentSessionService } from './agent-session.service';
import { AgentChatService } from './agent-chat.service';
import { AgentToolsService } from './agent-tools.service';
import { AgentUsageService } from './agent-usage.service';
import { AgentFeedbackService } from './agent-feedback.service';
import { AgentConsentService } from './agent-consent.service';
import { AgentAllowanceService } from './agent-allowance.service';
import { AgentSettingsService } from './agent-settings.service';
import { AgentRetentionService } from './agent-retention.service';
import { AgentRoleGuard } from './agent-role.guard';
import { MailModule } from 'src/modules/mail';

/**
 * The assistant surface: sessions, transcripts, tools and the streaming chat
 * endpoint.
 *
 * `AiModule` supplies provider and model resolution, which stay platform-level
 * concerns. `McpModule` supplies `McpContextFactory` — the tool definitions
 * still live under `mcp/tools`, and duplicating 204 of them here to avoid one
 * import would guarantee the two drift. What B2 removed was the *runtime*
 * dependency: the assistant no longer speaks MCP over HTTP to its own process,
 * it just borrows the registrations.
 */
@Module({
  imports: [PrismaModule, AiModule, McpModule, MailModule],
  controllers: [AgentController],
  providers: [
    AgentSessionService,
    AgentChatService,
    AgentToolsService,
    AgentUsageService,
    AgentFeedbackService,
    AgentConsentService,
    AgentAllowanceService,
    AgentSettingsService,
    AgentRetentionService,
    AgentRoleGuard,
  ],
  exports: [
    AgentSessionService,
    AgentToolsService,
    AgentUsageService,
    AgentAllowanceService,
  ],
})
export class AgentModule {}
