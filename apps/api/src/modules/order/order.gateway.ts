import { withLegacyBusinessId } from 'src/lib/common/utils/legacy-business-id.util';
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
  socketCorsDelegate,
  currentSocketUser,
  deviceRoom,
  getSocketUser,
  socketDevice,
  isBusinessBlocked,
  loadBusinessStatus,
  resolveBusinessMembership,
  type SocketUser,
} from 'src/lib/common/utils';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  CATALOG_CHANGED_SOCKET_EVENT,
  MEMBER_CHANGED_SOCKET_EVENT,
  MENU_PUBLISHED_SOCKET_EVENT,
  memberRoom,
  orderCallNumber,
  REMOTE_APPROVAL_SOCKET_EVENT,
  SETTINGS_CHANGED_SOCKET_EVENT,
  toSocketOrder,
} from '@ocopus/domain';
import {
  CATALOG_CHANGED_EVENT,
  CatalogChangedEvent,
} from 'src/lib/events/catalog.events';
import {
  SETTINGS_CHANGED_EVENT,
  SettingsChangedEvent,
} from 'src/lib/events/settings.events';
import {
  MEMBER_CHANGED_EVENT,
  MemberChangedEvent,
} from 'src/lib/events/member.events';
import { CatalogChangedCoalescer } from 'src/lib/events/catalog-changed.coalescer';
import {
  MANAGER_APPROVAL_CHANGED_EVENT,
  ManagerApprovalChangedEvent,
} from 'src/lib/events/manager-approval.events';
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
  DELIVERY_UPDATED_SOCKET_EVENT,
  FLOOR_UPDATED_SOCKET_EVENT,
  TABLE_UPDATED_SOCKET_EVENT,
  type DeliveryUpdatedPayload,
  type FloorUpdatedPayload,
  type TableUpdatedPayload,
} from '@ocopus/domain';
import {
  DELIVERY_UPDATED_EVENT,
  DeliveryUpdatedEvent,
  DEVICE_REVOKED_EVENT,
  DeviceRevokedEvent,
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

/** Every board ping: the staff hall board (members of the business). */
export const memberDisplayRoom = (businessId: string) =>
  `display:${businessId}`;
/** Pings filtered like the public feed: anonymous and non-member screens. */
export const publicDisplayRoom = (businessId: string) =>
  `display-public:${businessId}`;

/** What decides whether a public screen hears about an order. */
const displayMeta = (order: unknown): { orderType?: unknown } => ({
  orderType: (order as { orderType?: unknown } | null)?.orderType,
});

/** `join:display` takes the slug, or `{slug, audience: 'public'}`. */
export function parseDisplayJoin(
  body: unknown,
): { slug: string; publicOnly: boolean } | null {
  if (typeof body === 'string') {
    return body.trim() ? { slug: body, publicOnly: false } : null;
  }
  if (body && typeof body === 'object') {
    const b = body as { slug?: unknown; audience?: unknown };
    if (typeof b.slug === 'string' && b.slug.trim()) {
      return { slug: b.slug, publicOnly: b.audience === 'public' };
    }
  }
  return null;
}

/**
 * An order as the `business:<id>` room may see it (customers-brief BE-CUS-18).
 * Every member of the business joins that room, whatever their role, so the
 * payload carries no customer phone, email or address, and no guest
 * `trackingToken` (a bearer capability for the public track/cancel/pay
 * routes); an included `customer` keeps only its id and name. Screens that
 * need the contact details fetch the order over HTTP, where the role checks
 * run. The field lists live in `@ocopus/domain` (`ORDER_PII_FIELDS`), shared
 * with the clients' persisted projection (read-layer-brief §4.3).
 */
export { toSocketOrder };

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
 * - `display:<id>` / `display-public:<id>` — the order boards (the staff hall
 *   board and the public `/display/<slug>`). Joined by slug; members get
 *   every ping, everyone else only what the public feed shows, and only
 *   while the business's public board is on. Pings are
 *   `{ orderId, status, callNumber, readyAt }`, never the order; the board
 *   re-fetches its (PII-free) queue over HTTP.
 *
 * Anonymous connections are therefore allowed, but can only join display rooms.
 */
@WebSocketGateway({
  cors: socketCorsDelegate,
  namespace: '/orders',
})
export class OrderGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(OrderGateway.name);

  /** `catalog:changed`, at most one per business per 500 ms (BE-READ-02). */
  private readonly catalogChanged = new CatalogChangedCoalescer((payload) =>
    this.server
      ?.to(`business:${payload.businessId}`)
      .emit(CATALOG_CHANGED_SOCKET_EVENT, payload),
  );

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
    // A native app socket joins its device's room, so revoking the device
    // drops it at once (TAURI-03).
    const device = socketDevice(client);
    if (device) await client.join(deviceRoom(device.id));
    this.logger.debug(
      `Client connected: ${client.id} (${user ? `user ${user.id}` : 'anonymous'})`,
    );
  }

  /** A revoked device loses every socket, on every instance (TAURI-03). */
  @OnEvent(DEVICE_REVOKED_EVENT)
  handleDeviceRevoked(event: DeviceRevokedEvent) {
    this.server?.in(deviceRoom(event.deviceId)).disconnectSockets(true);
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
    const device = socketDevice(client);
    if (device?.kind === 'shared' && device.businessId !== businessId) {
      return wsError(
        'DEVICE_BUSINESS_MISMATCH',
        'This device only reaches the business it was paired to.',
      );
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
    // The member's own room (BE-READ-05): `member:changed` for any of their
    // businesses reaches every socket of theirs that holds a business room.
    await client.join(memberRoom(user.id));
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
   * Subscribe an order board (the public `/display/:slug` and the staff hall
   * board). The body is the slug, or `{slug, audience: 'public'}` from a
   * public screen, which is then judged as a passer-by whatever cookie the
   * browser holds (a TV a manager once signed in on).
   *
   * Same rules as the HTTP feed (BE-PUB-01, -04): a public caller of a board
   * that is off gets `NOT_FOUND`, the same as an unknown slug, before any
   * status is revealed; suspended / deleted businesses are refused with
   * their code. Members join `display:<id>` (every ping); everyone else joins
   * `display-public:<id>`, whose pings follow the public feed's rules. At most
   * {@link DISPLAY_JOINS_PER_MINUTE} attempts per socket per minute.
   */
  @SubscribeMessage('join:display')
  async handleJoinDisplay(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ) {
    const join = parseDisplayJoin(body);
    if (!join) {
      return wsError('INVALID_SLUG', 'A display slug is required.');
    }
    if (!this.allowDisplayJoin(client)) {
      return wsError(
        'RATE_LIMITED',
        'Too many board subscriptions. Try again in a minute.',
      );
    }
    const board = await this.display.resolveBoard(join.slug);
    if (!board) {
      return wsError('NOT_FOUND', 'Business not found');
    }
    const audience = join.publicOnly
      ? 'public'
      : await this.display.audienceOf(
          board,
          (await currentSocketUser(client, this.betterAuth.api))?.id,
        );
    if (audience === 'public' && !board.publicBoard) {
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
    this.boardSlugs.set(board.id, join.slug);
    if (audience === 'member') {
      await client.leave(publicDisplayRoom(board.id));
      await client.join(memberDisplayRoom(board.id));
    } else {
      await client.leave(memberDisplayRoom(board.id));
      await client.join(publicDisplayRoom(board.id));
    }
    return { event: 'joined:display', data: { slug: join.slug } };
  }

  @SubscribeMessage('leave:display')
  async handleLeaveDisplay(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: unknown,
  ) {
    const join = parseDisplayJoin(body);
    if (!join) {
      return wsError('INVALID_SLUG', 'A display slug is required.');
    }
    const board = await this.display.resolveBoard(join.slug);
    if (board) {
      await client.leave(memberDisplayRoom(board.id));
      await client.leave(publicDisplayRoom(board.id));
    }
    return { event: 'left:display', data: { slug: join.slug } };
  }

  /** business id → slug, for re-checking a public board before a ping. */
  private readonly boardSlugs = new Map<string, string>();

  private async slugOf(businessId: string): Promise<string | null> {
    const known = this.boardSlugs.get(businessId);
    if (known) return known;
    let slug: string | null;
    try {
      const row: { slug: string } | null =
        await this.prisma.business.findUnique({
          where: { id: businessId },
          select: { slug: true },
        });
      slug = row?.slug ?? null;
    } catch {
      slug = null;
    }
    if (slug) {
      if (this.boardSlugs.size > 5_000) this.boardSlugs.clear();
      this.boardSlugs.set(businessId, slug);
    }
    return slug;
  }

  /**
   * Ping the board rooms. Deliberately minimal: never the order object,
   * which carries customer PII and the tracking token (BE-PUB-06 adds only
   * the call number and `readyAt`). The queue memo is dropped first, so the
   * boards' refetch sees the change (BE-PUB-05).
   *
   * Members get every ping. Public screens get only what the public feed
   * shows: no delivery orders (D6) and nothing still awaiting approval; and
   * when the board has been turned off, or the business suspended or
   * deleted, the public room is emptied instead (the screens' next fetch
   * shows the matching state).
   */
  private emitDisplayChanged(
    businessId: string,
    ping: DisplayPing,
    meta: { orderType?: unknown } = {},
  ) {
    const send = async () => {
      this.server
        ?.to(memberDisplayRoom(businessId))
        .emit('display:changed', ping);
      if (meta.orderType === 'delivery' || ping.status === 'pending_approval') {
        return;
      }
      const slug = await this.slugOf(businessId);
      const board = slug ? await this.display.resolveBoard(slug) : null;
      const room = publicDisplayRoom(businessId);
      if (!board || !board.publicBoard || isBusinessBlocked(board.status)) {
        this.server?.in(room).socketsLeave(room);
        return;
      }
      this.server?.to(room).emit('display:changed', ping);
    };
    const run = () =>
      void send().catch((err: unknown) =>
        this.logger.warn(
          `display:changed for ${businessId} failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        ),
      );
    void this.display.changed(businessId).then(run, run);
  }

  // Methods to emit events to clients
  emitOrderCreated(businessId: string, order: any) {
    this.server
      .to(`business:${businessId}`)
      .emit('order:created', withLegacyBusinessId(toSocketOrder(order)));
    this.emitDisplayChanged(businessId, displayPing(order), displayMeta(order));
    this.logger.log(`Emitted order:created for business ${businessId}`);
  }

  emitOrderUpdated(businessId: string, order: any) {
    this.server
      .to(`business:${businessId}`)
      .emit('order:updated', withLegacyBusinessId(toSocketOrder(order)));
    this.emitDisplayChanged(businessId, displayPing(order), displayMeta(order));
    this.logger.log(`Emitted order:updated for business ${businessId}`);
  }

  emitItemStatusChanged(
    businessId: string,
    data: { orderId: string; itemId: string; status: string; order: unknown },
  ) {
    this.server.to(`business:${businessId}`).emit('item:status', {
      ...data,
      order: withLegacyBusinessId(toSocketOrder(data.order)),
    });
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
   * Delivery changes (BE-DLV-02): `delivery:updated {deliveryId, orderId,
   * status, reason}` on the business room after the write committed
   * (created, assigned, reassigned, status, cancelled, rider link). Ids and
   * a status only, no PII; the board refetches on it. Never sent to display
   * rooms.
   */
  @OnEvent(DELIVERY_UPDATED_EVENT)
  handleDeliveryUpdated(event: DeliveryUpdatedEvent) {
    this.emitDeliveryUpdated(event.businessId, {
      deliveryId: event.deliveryId,
      orderId: event.orderId,
      status: event.status,
      reason: event.reason,
    });
  }

  emitDeliveryUpdated(businessId: string, payload: DeliveryUpdatedPayload) {
    this.server
      ?.to(`business:${businessId}`)
      .emit(DELIVERY_UPDATED_SOCKET_EVENT, payload);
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

  /**
   * A remote approval request changed (BE-NAT-01): the waiting till and
   * every Owner home on this business hear the id and status only. No
   * discount, amount or token rides the socket; the till claims its token
   * over HTTP, as the requesting cashier.
   */
  @OnEvent(MANAGER_APPROVAL_CHANGED_EVENT)
  handleManagerApprovalChanged(event: ManagerApprovalChangedEvent) {
    this.server
      ?.to(`business:${event.businessId}`)
      .emit(REMOTE_APPROVAL_SOCKET_EVENT, {
        requestId: event.requestId,
        status: event.status,
      });
  }

  /**
   * A catalog write committed (BE-READ-02): `catalog:changed {businessId,
   * revision, scopes}` on the business room, coalesced per business. No PII,
   * no prices; screens refetch the menu when the revision is newer than
   * their copy.
   */
  @OnEvent(CATALOG_CHANGED_EVENT)
  handleCatalogChanged(event: CatalogChangedEvent) {
    this.catalogChanged.push(event.businessId, event.revision, event.scopes);
  }

  /**
   * A versioned settings save committed (BE-READ-03): `settings:changed
   * {businessId, versions, sections}` on the business room. Section names
   * and version numbers only, never a setting's value.
   */
  @OnEvent(SETTINGS_CHANGED_EVENT)
  handleSettingsChanged(event: SettingsChangedEvent) {
    this.server
      ?.to(`business:${event.businessId}`)
      .emit(SETTINGS_CHANGED_SOCKET_EVENT, {
        businessId: event.businessId,
        versions: event.versions,
        sections: event.sections,
      });
  }

  /**
   * A membership changed (BE-READ-05): `member:changed {businessId}` to the
   * member's own room, ids only. On removal or suspension their sockets also
   * leave the business room and its member display room on this gateway
   * (the waitlist gateway's room is left to their next join's membership
   * check), so no further order of that business reaches them here.
   */
  @OnEvent(MEMBER_CHANGED_EVENT)
  handleMemberChanged(event: MemberChangedEvent) {
    const room = this.server?.to(memberRoom(event.userId));
    room?.emit(MEMBER_CHANGED_SOCKET_EVENT, { businessId: event.businessId });
    if (event.lostAccess) {
      this.server
        ?.in(memberRoom(event.userId))
        .socketsLeave([
          `business:${event.businessId}`,
          memberDisplayRoom(event.businessId),
        ]);
    }
  }

  @OnEvent('menu.published')
  handleMenuPublished(payload: { businessId: string }) {
    this.emitMenuPublished(payload.businessId);
  }

  emitMenuPublished(businessId: string) {
    this.server
      .to(`business:${businessId}`)
      .emit(MENU_PUBLISHED_SOCKET_EVENT, { businessId });
    this.logger.log(`Emitted menu:published for business ${businessId}`);
  }
}
