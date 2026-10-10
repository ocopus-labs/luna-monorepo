import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import {
  frontendOrigins,
  currentSocketUser,
  getSocketUser,
  isBusinessBlocked,
  loadBusinessStatus,
  resolveBusinessMembership,
  type SocketUser,
} from 'src/lib/common/utils';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { orderCallNumber } from '@ocopus/domain';
import { DisplayService } from './display.service';
import { MaintenanceService } from 'src/modules/maintenance/maintenance.service';
import {
  maintenanceSocketMiddleware,
  type MaintenanceSessionResolver,
} from 'src/lib/common/guards/maintenance.guard';
import {
  CATALOG_STOCK_STATE_EVENT,
  CATALOG_STOCK_STATE_SOCKET_EVENT,
  type CatalogStockStateEvent,
} from 'src/lib/events/inventory.events';
import {
  FLOOR_UPDATED_SOCKET_EVENT,
  TABLE_UPDATED_SOCKET_EVENT,
  type FloorUpdatedPayload,
  type TableUpdatedPayload,
} from '@ocopus/domain';
import {
  FLOOR_UPDATED_EVENT,
  FloorUpdatedEvent,
  TABLE_UPDATED_EVENT,
  TableUpdatedEvent,
} from 'src/lib/events';

/** Error ack shape returned to the client when a join is refused. */
type WsErrorAck = {
  event: 'error';
  data: { code: string; message: string };
};

/** What a `display:changed` ping may carry: numbers and status, no PII (BE-PUB-06). */
export interface DisplayPing {
  orderId: string | null;
  status: string | null;
  /** The number on the board (D7), when the order object was at hand. */
  callNumber: string | null;
  /** When it became ready (`ready` / `serving`), else null. */
  readyAt: string | null;
}

/** Pull just the PII-free fields the display room may see from an order. */
export const displayPing = (order: unknown): DisplayPing => {
  const o = (order ?? {}) as {
    id?: unknown;
    status?: unknown;
    orderNumber?: unknown;
    dailyNumber?: unknown;
    timestamps?: unknown;
  };
  const status = typeof o.status === 'string' ? o.status : null;
  const stamps =
    o.timestamps && typeof o.timestamps === 'object'
      ? (o.timestamps as { readyAt?: unknown })
      : {};
  return {
    orderId: typeof o.id === 'string' ? o.id : null,
    status,
    callNumber:
      typeof o.orderNumber === 'string'
        ? orderCallNumber(
            o.orderNumber,
            typeof o.dailyNumber === 'number' ? o.dailyNumber : null,
          )
        : null,
    readyAt:
      (status === 'ready' || status === 'serving') &&
      typeof stamps.readyAt === 'string'
        ? stamps.readyAt
        : null,
  };
};

/** BE-PUB-04: `join:display` attempts allowed per socket per minute. */
export const DISPLAY_JOINS_PER_MINUTE = 10;

/**
 * Order fields never sent over a socket: customer PII (BE-CUS-18), and the
 * guest's `trackingToken`, which is a bearer capability for the public
 * track/cancel/pay routes and has no use on a staff screen.
 */
const ORDER_PII_FIELDS = [
  'customerInfo',
  'deliveryAddress',
  'trackingToken',
  // Not Order columns, but flattened shapes some callers emit.
  'customerPhone',
  'customerEmail',
] as const;

/** The only fields of an included `customer` relation a socket may carry. */
const SOCKET_CUSTOMER_FIELDS = ['id', 'name'] as const;

/**
 * An order as the `business:<id>` room may see it (customers-brief BE-CUS-18).
 * Every member of the business joins that room, whatever their role, so the
 * payload carries no customer phone, email or address: `customerInfo` and
 * `deliveryAddress` are dropped, and an included `customer` keeps only its id
 * and name. Screens that need the contact details fetch the order over HTTP,
 * where the role checks run. Non-objects pass through unchanged.
 */
export function toSocketOrder<T>(order: T): T {
  if (!order || typeof order !== 'object' || Array.isArray(order)) return order;
  const copy: Record<string, unknown> = {
    ...(order as Record<string, unknown>),
  };
  for (const field of ORDER_PII_FIELDS) delete copy[field];
  const customer = copy.customer;
  if (customer && typeof customer === 'object') {
    const source = customer as Record<string, unknown>;
    copy.customer = Object.fromEntries(
      SOCKET_CUSTOMER_FIELDS.filter((f) => f in source).map((f) => [
        f,
        source[f],
      ]),
    );
  }
  return copy as T;
}

const wsError = (code: string, message: string): WsErrorAck => ({
  event: 'error',
  data: { code, message },
});

/**
 * Staff-facing order stream.
 *
 * Two kinds of room live here, and they carry very different payloads:
 *
 * - `business:<id>` — order objects stripped of customer contact details by
 *   `toSocketOrder` (BE-CUS-18; screens fetch those over HTTP). Joining
 *   requires a staff session AND active membership of that business
 *   (BusinessUser, or the franchise fallback) — the same rule
 *   `BusinessAccessGuard` applies over HTTP, which never runs for sockets.
 *
 * - `display:<id>` — for the anonymous customer-facing order board at
 *   `/display/<slug>`. Joined by slug, no session needed, and it only ever
 *   receives `{ orderId, status }` change pings; the board re-fetches its
 *   (already public, PII-free) queue over HTTP.
 *
 * Anonymous connections are therefore allowed, but can only join display rooms.
 */
@WebSocketGateway({
  cors: {
    origin: [...frontendOrigins(), 'http://localhost:4173'],
    credentials: true,
  },
  namespace: '/orders',
})
export class OrderGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(OrderGateway.name);

  private fallbackDisplay?: DisplayService;

  constructor(
    private readonly betterAuth: BetterAuthService,
    private readonly prisma: PrismaService,
    @Optional() private readonly maintenance?: MaintenanceService,
    @Optional() private readonly displayService?: DisplayService,
  ) {}

  /** The board lookup and memo (shared with the HTTP feed, BE-PUB-04/05). */
  private get display(): DisplayService {
    return (
      this.displayService ??
      (this.fallbackDisplay ??= new DisplayService(this.prisma))
    );
  }

  /** BE-PUB-04: a sliding per-socket window of join attempts. */
  private allowDisplayJoin(client: Socket, now = Date.now()): boolean {
    const data = (client.data ?? {}) as { displayJoins?: number[] };
    const recent = (data.displayJoins ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= DISPLAY_JOINS_PER_MINUTE) {
      data.displayJoins = recent;
      return false;
    }
    recent.push(now);
    data.displayJoins = recent;
    if (!client.data) (client as { data: unknown }).data = data;
    return true;
  }

  /** Maintenance refuses non-admin sockets at the handshake (D17). */
  afterInit(server: Server) {
    if (!this.maintenance || typeof server?.use !== 'function') return;
    server.use(
      maintenanceSocketMiddleware(
        this.maintenance,
        this.betterAuth.api as unknown as MaintenanceSessionResolver,
      ),
    );
  }

  async handleConnection(client: Socket) {
    const user = await this.userOf(client);
    this.logger.debug(
      `Client connected: ${client.id} (${user ? `user ${user.id}` : 'anonymous'})`,
    );
  }

  /** Staff session for this socket — resolved once, awaited by every handler. */
  private userOf(client: Socket): Promise<SocketUser | null> {
    return getSocketUser(client, this.betterAuth.api);
  }

  handleDisconnect(client: Socket) {
    this.logger.debug(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('join:business')
  async handleJoinBusiness(
    @ConnectedSocket() client: Socket,
    @MessageBody() businessId: unknown,
  ) {
    if (typeof businessId !== 'string' || businessId.trim() === '') {
      return wsError('INVALID_BUSINESS_ID', 'A business id is required.');
    }

    // Re-check the session on every join, not the connect-time answer.
    const user = await currentSocketUser(client, this.betterAuth.api);
    if (!user) {
      return wsError('UNAUTHENTICATED', 'Sign in to subscribe to orders.');
    }

    const membership = await resolveBusinessMembership(
      this.prisma,
      user.id,
      businessId,
    );
    if (!membership) {
      this.logger.warn(
        `Refused join:business ${businessId} for user ${user.id} (no membership)`,
      );
      return wsError('FORBIDDEN', 'You do not have access to this business');
    }

    // Same rule as BusinessAccessGuard (IDT-03): a suspended or deleted
    // business gets no live feed.
    const status = await loadBusinessStatus(this.prisma, businessId);
    if (isBusinessBlocked(status)) {
      return wsError(
        status === 'suspended' ? 'BUSINESS_SUSPENDED' : 'BUSINESS_DELETED',
        status === 'suspended'
          ? 'This business has been suspended.'
          : 'This business has been deleted.',
      );
    }

    await client.join(`business:${businessId}`);
    this.logger.debug(
      `Client ${client.id} joined business room: ${businessId}`,
    );
    return { event: 'joined', data: { businessId } };
  }

  @SubscribeMessage('leave:business')
  async handleLeaveBusiness(
    @ConnectedSocket() client: Socket,
    @MessageBody() businessId: unknown,
  ) {
    if (typeof businessId !== 'string' || businessId.trim() === '') {
      return wsError('INVALID_BUSINESS_ID', 'A business id is required.');
    }
    await client.leave(`business:${businessId}`);
    this.logger.debug(`Client ${client.id} left business room: ${businessId}`);
    return { event: 'left', data: { businessId } };
  }

  /**
   * Subscribe an order board for `slug` (the public `/display/:slug` and the
   * staff hall board). Same rules as the HTTP feed (BE-PUB-01, -04):
   * suspended / deleted businesses are refused with their code; when the
   * business hasn't turned the public board on, only a signed-in member may
   * join and everyone else gets `NOT_FOUND`, the same as an unknown slug.
   * At most {@link DISPLAY_JOINS_PER_MINUTE} attempts per socket per minute.
   */
  @SubscribeMessage('join:display')
  async handleJoinDisplay(
    @ConnectedSocket() client: Socket,
    @MessageBody() slug: unknown,
  ) {
    if (typeof slug !== 'string' || slug.trim() === '') {
      return wsError('INVALID_SLUG', 'A display slug is required.');
    }
    if (!this.allowDisplayJoin(client)) {
      return wsError(
        'RATE_LIMITED',
        'Too many board subscriptions. Try again in a minute.',
      );
    }
    const board = await this.display.resolveBoard(slug);
    if (!board) {
      return wsError('NOT_FOUND', 'Business not found');
    }
    if (isBusinessBlocked(board.status)) {
      return wsError(
        board.status === 'suspended'
          ? 'BUSINESS_SUSPENDED'
          : 'BUSINESS_DELETED',
        board.status === 'suspended'
          ? 'This business has been suspended.'
          : 'This business has been deleted.',
      );
    }
    if (!board.publicBoard) {
      const user = await currentSocketUser(client, this.betterAuth.api);
      const audience = await this.display.audienceOf(board, user?.id);
      if (audience !== 'member') {
        return wsError('NOT_FOUND', 'Business not found');
      }
    }
    await client.join(`display:${board.id}`);
    return { event: 'joined:display', data: { slug } };
  }

  @SubscribeMessage('leave:display')
  async handleLeaveDisplay(
    @ConnectedSocket() client: Socket,
    @MessageBody() slug: unknown,
  ) {
    if (typeof slug !== 'string' || slug.trim() === '') {
      return wsError('INVALID_SLUG', 'A display slug is required.');
    }
    const board = await this.display.resolveBoard(slug);
    if (board) await client.leave(`display:${board.id}`);
    return { event: 'left:display', data: { slug } };
  }

  /**
   * Ping the display room. Deliberately minimal: never the order object,
   * which carries customer PII and the tracking token (BE-PUB-06 adds only
   * the call number and `readyAt`). The queue memo is dropped first, so the
   * boards' refetch sees the change (BE-PUB-05).
   */
  private emitDisplayChanged(businessId: string, ping: DisplayPing) {
    const send = () =>
      this.server?.to(`display:${businessId}`).emit('display:changed', ping);
    void this.display.changed(businessId).then(send, send);
  }

  // Methods to emit events to clients
  emitOrderCreated(businessId: string, order: any) {
    this.server
      .to(`business:${businessId}`)
      .emit('order:created', toSocketOrder(order));
    this.emitDisplayChanged(businessId, displayPing(order));
    this.logger.log(`Emitted order:created for business ${businessId}`);
  }

  emitOrderUpdated(businessId: string, order: any) {
    this.server
      .to(`business:${businessId}`)
      .emit('order:updated', toSocketOrder(order));
    this.emitDisplayChanged(businessId, displayPing(order));
    this.logger.log(`Emitted order:updated for business ${businessId}`);
  }

  emitItemStatusChanged(
    businessId: string,
    data: { orderId: string; itemId: string; status: string; order: unknown },
  ) {
    this.server
      .to(`business:${businessId}`)
      .emit('item:status', { ...data, order: toSocketOrder(data.order) });
    this.logger.log(
      `Emitted item:status for order ${data.orderId}, item ${data.itemId}`,
    );
  }

  emitOrderCompleted(businessId: string, orderId: string) {
    this.server
      .to(`business:${businessId}`)
      .emit('order:completed', { orderId });
    this.emitDisplayChanged(businessId, {
      orderId,
      status: 'completed',
      callNumber: null,
      readyAt: null,
    });
    this.logger.log(`Emitted order:completed for order ${orderId}`);
  }

  /**
   * Table changes (BE-TBL-03): `table:updated {tableId, status, reason}` on
   * the business room, emitted after the write committed. No PII and no
   * session detail; the floor view refetches `GET …/tables` on it instead of
   * on every order event. Never sent to display rooms.
   */
  @OnEvent(TABLE_UPDATED_EVENT)
  handleTableUpdated(event: TableUpdatedEvent) {
    this.emitTableUpdated(event.businessId, {
      tableId: event.tableId,
      status: event.status,
      reason: event.reason,
    });
  }

  emitTableUpdated(businessId: string, payload: TableUpdatedPayload) {
    this.server
      ?.to(`business:${businessId}`)
      .emit(TABLE_UPDATED_SOCKET_EVENT, payload);
  }

  /**
   * Floor-plan changes: `floor:updated {areaId, layoutVersion, reason}` on the
   * business room after the write committed (layout save, area or fixture
   * edit, a table moved or resized). No PII; the floor refetches
   * `GET …/floor-areas` when the version is newer than its own.
   */
  @OnEvent(FLOOR_UPDATED_EVENT)
  handleFloorUpdated(event: FloorUpdatedEvent) {
    this.emitFloorUpdated(event.businessId, {
      areaId: event.areaId,
      layoutVersion: event.layoutVersion,
      reason: event.reason,
    });
  }

  emitFloorUpdated(businessId: string, payload: FloorUpdatedPayload) {
    this.server
      ?.to(`business:${businessId}`)
      .emit(FLOOR_UPDATED_SOCKET_EVENT, payload);
  }

  /**
   * Stock-derived availability (inventory-brief §5.3): `catalog:stock_state
   * {changes: [{menuItemId, optionId, state, portions}]}` on the business
   * room after the movement committed. No costs; POS patches tiles in place.
   */
  @OnEvent(CATALOG_STOCK_STATE_EVENT)
  handleCatalogStockState(event: CatalogStockStateEvent) {
    this.server
      ?.to(`business:${event.businessId}`)
      .emit(CATALOG_STOCK_STATE_SOCKET_EVENT, { changes: event.changes });
  }

  @OnEvent('menu.published')
  handleMenuPublished(payload: { businessId: string }) {
    this.emitMenuPublished(payload.businessId);
  }

  emitMenuPublished(businessId: string) {
    this.server
      .to(`business:${businessId}`)
      .emit('menu:published', { businessId });
    this.logger.log(`Emitted menu:published for business ${businessId}`);
  }
}
