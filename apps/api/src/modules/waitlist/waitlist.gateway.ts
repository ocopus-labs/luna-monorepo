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
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { OnEvent } from '@nestjs/event-emitter';
import { DEVICE_REVOKED_EVENT, DeviceRevokedEvent } from 'src/lib/events';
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
import { MaintenanceService } from 'src/modules/maintenance/maintenance.service';
import {
  presentWaitlistsContact,
  seesFullGuestContact,
} from 'src/lib/tables/reservation-contact';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  maintenanceSocketMiddleware,
  type MaintenanceSessionResolver,
} from 'src/lib/common/guards/maintenance.guard';

/**
 * The two rooms a business's queue goes to (CX follow-up to CX13): MANAGER+
 * sockets join the contact room and get full phones; STAFF (and any other
 * role) join the masked room and get `•••• 3210` only. A socket is in one
 * of them, decided from its membership role on every `join:business`.
 */
export function waitlistRoom(businessId: string, fullContact: boolean): string {
  return `business:${businessId}:${fullContact ? 'contact' : 'masked'}`;
}

const wsError = (code: string, message: string) => ({
  event: 'error' as const,
  data: { code, message },
});

/**
 * Staff-only waitlist stream: `waitlist:updated` carries guest names and
 * phone numbers (full for MANAGER+, last four digits for STAFF, see
 * {@link waitlistRoom}), so there is no anonymous use. Connections without a staff
 * session are disconnected, and `join:business` requires active membership of
 * that business (BusinessUser, or the franchise fallback). The public
 * `/waitlist/track/<token>` page polls HTTP and never connects here.
 */
@WebSocketGateway({
  cors: socketCorsDelegate,
  namespace: '/waitlist',
})
export class WaitlistGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnGatewayInit
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(WaitlistGateway.name);

  constructor(
    private readonly betterAuth: BetterAuthService,
    private readonly prisma: PrismaService,
    @Optional() private readonly maintenance?: MaintenanceService,
  ) {}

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
    if (!user) {
      this.logger.warn(`Rejected unauthenticated client: ${client.id}`);
      client.emit(
        'error',
        wsError('UNAUTHENTICATED', 'Sign in to subscribe to the waitlist.')
          .data,
      );
      client.disconnect(true);
      return;
    }
    const device = socketDevice(client);
    if (device) await client.join(deviceRoom(device.id));
    this.logger.debug(`Client connected: ${client.id} (user ${user.id})`);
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
      return wsError(
        'UNAUTHENTICATED',
        'Sign in to subscribe to the waitlist.',
      );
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

    const full = seesFullGuestContact(membership.role);
    // A role change since an earlier join moves the socket between rooms.
    await client.leave(waitlistRoom(businessId, !full));
    await client.join(waitlistRoom(businessId, full));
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
    await client.leave(waitlistRoom(businessId, true));
    await client.leave(waitlistRoom(businessId, false));
    this.logger.debug(`Client ${client.id} left business room: ${businessId}`);
    return { event: 'left', data: { businessId } };
  }

  /** `queue` is decrypted; each room gets it as its role may read it. */
  emitQueueUpdate(businessId: string, queue: readonly unknown[]) {
    this.server
      .to(waitlistRoom(businessId, true))
      .emit(
        'waitlist:updated',
        withLegacyBusinessId(
          presentWaitlistsContact(queue, USER_ROLES.MANAGER),
        ),
      );
    this.server
      .to(waitlistRoom(businessId, false))
      .emit(
        'waitlist:updated',
        withLegacyBusinessId(presentWaitlistsContact(queue, USER_ROLES.STAFF)),
      );
    this.logger.log(
      `Emitted waitlist:updated for business ${businessId} (${queue.length} entries)`,
    );
  }
}
