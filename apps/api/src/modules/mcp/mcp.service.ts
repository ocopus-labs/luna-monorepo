import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { randomUUID } from 'crypto';

import { McpContextFactory } from './mcp-context.factory';
import { McpSessionRegistry, accessFingerprint } from './session-registry';
import { McpSessionStore } from './mcp-session-store';
import { FixedWindowRateLimiter } from './rate-limiter';
import { registerAllTools } from './tools';
import { registerAllResources } from './resources';
import { PRODUCT_NAME } from 'src/lib/branding/brand';
import { toNodeHttp } from 'src/lib/http';

const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
/**
 * Live sessions one key may hold (BE-KEY-08). A new `initialize` past this
 * closes the key's least recently used session, so a leaked key or a client
 * that never deletes its sessions can't grow memory without bound.
 */
export const MAX_SESSIONS_PER_KEY = 5;
interface SessionEntry {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastActivity: number;
  apiKeyId: string;
  /** `accessFingerprint` of the grants the server's tools were registered with. */
  access: string;
}

@Injectable()
export class McpService implements OnModuleDestroy {
  private readonly logger = new Logger(McpService.name);
  /** Shared with ApiKeyService so revoking a key closes its sessions (L4). */
  private readonly sessions: McpSessionRegistry<SessionEntry>;
  private cleanupInterval: ReturnType<typeof setInterval>;

  private readonly rateLimits = new FixedWindowRateLimiter();

  constructor(
    private readonly contextFactory: McpContextFactory,
    sessionStore: McpSessionStore,
  ) {
    this.sessions =
      sessionStore.registry as unknown as McpSessionRegistry<SessionEntry>;
    this.cleanupInterval = setInterval(
      () => this.cleanupSessions(),
      5 * 60 * 1000,
    );
    // A background sweep should never be the reason the process stays alive,
    // so it does not delay a graceful shutdown.
    this.cleanupInterval.unref?.();
  }

  onModuleDestroy() {
    clearInterval(this.cleanupInterval);
    for (const entry of this.sessions.drain()) {
      entry.server.close().catch(() => {});
    }
  }

  checkRateLimit(apiKeyId: string, limit: number): void {
    this.rateLimits.check(apiKeyId, limit);
  }

  async handleRequest(
    req: any,
    res: any,
    body: any,
    apiKeyContext: {
      id: string;
      name: string;
      userId: string;
      restaurantId: string;
      scopes: string[];
      permissions: string[];
      role?: string;
      readOnlyScopes?: string[];
      rateLimit: number;
      userName: string;
    },
  ): Promise<void> {
    this.checkRateLimit(apiKeyContext.id, apiKeyContext.rateLimit);

    const sessionId = req.headers['mcp-session-id'] as string | undefined;

    // Try to reuse existing session
    if (sessionId && this.sessions.has(sessionId)) {
      const entry = this.sessions.resolveOwned(sessionId, apiKeyContext.id);
      if (!entry) {
        res
          .status(403)
          .json({ error: 'Session does not belong to this API key' });
        return;
      }
      if (entry.access !== accessFingerprint(apiKeyContext)) {
        // 404 is the transport's "session gone, re-initialize" signal; the new
        // session registers tools against the key's current grants.
        await entry.server.close().catch(() => {});
        this.sessions.delete(sessionId);
        res.status(404).json({
          jsonrpc: '2.0',
          error: {
            code: -32001,
            message:
              'Session expired because this API key’s access changed. Re-initialize.',
          },
          id: null,
        });
        return;
      }
      this.sessions.touch(entry);
      const node = toNodeHttp(req, res);
      await entry.transport.handleRequest(node.req, node.res, body);
      return;
    }

    // Initialize new session
    if (isInitializeRequest(body)) {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          for (const evicted of this.sessions.evictOldestForKey(
            apiKeyContext.id,
            MAX_SESSIONS_PER_KEY,
          )) {
            evicted.server.close().catch(() => {});
          }
          this.sessions.add(sid, {
            transport,
            server,
            lastActivity: Date.now(),
            apiKeyId: apiKeyContext.id,
            access: accessFingerprint(apiKeyContext),
          });
          // The session id is deliberately not logged. It authorises access to
          // this session, so anything that can read the logs could otherwise
          // attach to a live stream.
          this.logger.log(
            `MCP session created for key "${apiKeyContext.name}" (business: ${apiKeyContext.restaurantId})`,
          );
        },
      });

      const server = this.createServer(apiKeyContext);
      await server.connect(transport);
      const node = toNodeHttp(req, res);
      await transport.handleRequest(node.req, node.res, body);
      return;
    }

    // No session and not an initialize request
    res.status(400).json({
      jsonrpc: '2.0',
      error: {
        code: -32600,
        message:
          'Bad Request: No valid session. Send an initialize request first.',
      },
      id: null,
    });
  }

  async handleGetRequest(req: any, res: any, apiKeyId: string): Promise<void> {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    const entry = this.sessions.resolveOwned(sessionId, apiKeyId);
    if (!entry) {
      res.status(400).json({ error: 'Invalid or missing session' });
      return;
    }
    this.sessions.touch(entry);
    const node = toNodeHttp(req, res);
    await entry.transport.handleRequest(node.req, node.res);
  }

  async handleDeleteRequest(
    req: any,
    res: any,
    apiKeyId: string,
  ): Promise<void> {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    const entry = this.sessions.resolveOwned(sessionId, apiKeyId);
    if (entry) {
      await entry.server.close();
      this.sessions.delete(sessionId!);
      this.logger.log(`MCP session closed for key ${apiKeyId}`);
    }
    // Reported as success either way: a caller deleting a session they do not
    // own learns nothing, and an already-expired session is not an error.
    res.status(200).json({ message: 'Session closed' });
  }

  private createServer(apiKeyContext: {
    id: string;
    name: string;
    userId: string;
    restaurantId: string;
    scopes: string[];
    permissions: string[];
    role?: string;
    readOnlyScopes?: string[];
    userName: string;
  }): McpServer {
    const server = new McpServer(
      {
        name: `${PRODUCT_NAME} MCP Server`,
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: {},
          resources: {},
        },
      },
    );

    const ctx = this.contextFactory.build({
      businessId: apiKeyContext.restaurantId,
      userId: apiKeyContext.userId,
      userName: apiKeyContext.userName,
      scopes: apiKeyContext.scopes,
      permissions: apiKeyContext.permissions,
      role: apiKeyContext.role,
      readOnlyScopes: apiKeyContext.readOnlyScopes,
      source: 'mcp',
      apiKeyId: apiKeyContext.id,
      apiKeyName: apiKeyContext.name,
    });
    registerAllTools(server, ctx);
    registerAllResources(server, ctx);

    return server;
  }

  private cleanupSessions(): void {
    for (const { entry } of this.sessions.reap(SESSION_TIMEOUT_MS)) {
      entry.server.close().catch(() => {});
      this.logger.log(`MCP session expired for key ${entry.apiKeyId}`);
    }
  }
}
