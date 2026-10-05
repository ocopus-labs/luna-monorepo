import { Injectable, Logger } from '@nestjs/common';
import { McpSessionRegistry, type McpSessionEntry } from './session-registry';

/**
 * The process's live MCP sessions, as a provider both `McpService` (which
 * creates and serves them) and `ApiKeyService` (which revokes keys) can reach.
 *
 * Its own file, free of the MCP SDK, so `ApiKeyService` and its spec do not
 * have to load the ESM-only SDK just to close sessions. Sessions are
 * process-local (AI-27): on a multi-instance deploy a revoked key's sessions on
 * other instances end at their next request, when validation refuses the key.
 */
@Injectable()
export class McpSessionStore {
  private readonly logger = new Logger(McpSessionStore.name);
  readonly registry = new McpSessionRegistry<McpSessionEntry>();

  /** Close and forget every session opened with `apiKeyId` (L4). */
  async closeForKey(apiKeyId: string): Promise<number> {
    const entries = this.registry.removeForKey(apiKeyId);
    await Promise.all(
      entries.map((entry) => entry.server.close().catch(() => undefined)),
    );
    if (entries.length > 0) {
      this.logger.log(
        `Closed ${entries.length} MCP session(s) for revoked key ${apiKeyId}`,
      );
    }
    return entries.length;
  }
}
