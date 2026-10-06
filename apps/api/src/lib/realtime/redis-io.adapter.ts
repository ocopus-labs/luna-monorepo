import { Logger } from '@nestjs/common';
import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';

/**
 * Socket.IO adapter that fans emits out through Redis pub/sub, so a
 * `server.to(room).emit(...)` on one instance reaches sockets connected to any
 * other instance (INF-11). Without it, an order created on instance A never
 * reaches the KDS/POS whose socket landed on instance B.
 *
 * Only the transport between instances changes; gateways, namespaces, rooms
 * and their connection auth are untouched.
 *
 * Note: Socket.IO's HTTP long-polling transport still needs sticky sessions at
 * the proxy when more than one instance runs (the handshake and subsequent
 * polls must hit the same instance). WebSocket-only clients do not.
 */
export class RedisIoAdapter extends IoAdapter {
  protected override readonly logger = new Logger(RedisIoAdapter.name);
  private adapterConstructor: ReturnType<typeof createAdapter> | undefined;
  private pubClient: Redis | undefined;
  private subClient: Redis | undefined;

  constructor(
    app: INestApplicationContext,
    private readonly redisUrl: string,
  ) {
    super(app);
  }

  async connectToRedis(): Promise<void> {
    const pubClient = new Redis(this.redisUrl, {
      connectionName: 'socket.io-pub',
      lazyConnect: true,
    });
    const subClient = pubClient.duplicate({ connectionName: 'socket.io-sub' });
    const onError = (err: Error) =>
      this.logger.error(`Socket.IO Redis error: ${err.message}`);
    pubClient.on('error', onError);
    subClient.on('error', onError);

    await Promise.all([pubClient.connect(), subClient.connect()]);

    this.pubClient = pubClient;
    this.subClient = subClient;
    this.adapterConstructor = createAdapter(pubClient, subClient);
    this.logger.log('Socket.IO using the Redis adapter (cross-instance emits)');
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, options) as Server;
    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
    }
    return server;
  }

  async dispose(): Promise<void> {
    await super.dispose();
    await Promise.all(
      [this.pubClient, this.subClient].map((client) =>
        client?.quit().catch(() => client.disconnect()),
      ),
    );
  }
}
