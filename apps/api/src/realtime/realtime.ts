import {
  OnGatewayConnection,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { Organizations } from '../organizations/organizations';

@WebSocketGateway()
export class Realtime implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer() private readonly server: Server;

  constructor(
    private readonly auth: AuthService,
    private readonly organizations: Organizations,
  ) {}

  afterInit(server: Server) {
    server.use((socket, next) => {
      const token = socket.handshake.auth.token;
      if (typeof token !== 'string' || token.length > 4096) {
        next(new Error('Unauthorized'));
        return;
      }
      void this.auth
        .authenticate(token)
        .then((user) => this.organizations.list(user))
        .then((memberships) => {
          socket.data.rooms = memberships.map((org) => `org:${org.id}`);
          next();
        })
        .catch(() => next(new Error('Unauthorized')));
    });
  }

  async handleConnection(socket: Socket) {
    await socket.join(socket.data.rooms);
    if (!socket.connected) return;
    const timer = setInterval(() => {
      void this.auth.authenticate(socket.handshake.auth.token).catch(() => {
        socket.disconnect(true);
      });
    }, 30000);
    timer.unref();
    socket.once('disconnect', () => clearInterval(timer));
  }

  emit(organizationId: string, event: string, details: object) {
    this.server?.to(`org:${organizationId}`).emit(event, details);
  }
}
