import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';

@WebSocketGateway({
  cors: {
    origin: [
      ...(process.env.FRONTEND_URL || 'http://localhost:5173').split(','),
      'http://localhost:4173',
    ],
    credentials: true,
  },
  namespace: '/waitlist',
})
export class WaitlistGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(WaitlistGateway.name);

  handleConnection(client: Socket) {
    this.logger.log(`Client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('join:business')
  handleJoinBusiness(
    @ConnectedSocket() client: Socket,
    @MessageBody() businessId: string,
  ) {
    client.join(`business:${businessId}`);
    this.logger.log(`Client ${client.id} joined business room: ${businessId}`);
    return { event: 'joined', data: { businessId } };
  }

  @SubscribeMessage('leave:business')
  handleLeaveBusiness(
    @ConnectedSocket() client: Socket,
    @MessageBody() businessId: string,
  ) {
    client.leave(`business:${businessId}`);
    this.logger.log(`Client ${client.id} left business room: ${businessId}`);
    return { event: 'left', data: { businessId } };
  }

  emitQueueUpdate(businessId: string, queue: any[]) {
    this.server
      .to(`business:${businessId}`)
      .emit('waitlist:updated', queue);
    this.logger.log(
      `Emitted waitlist:updated for business ${businessId} (${queue.length} entries)`,
    );
  }
}
