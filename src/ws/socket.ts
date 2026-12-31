import http from 'http';
import { Server, Socket } from 'socket.io';
import { verifyKeycloakToken, AuthUser } from '../middleware/auth';
import {
  handleGameAction,
  handleGameStart,
  handleGameState,
  handleRoomJoin,
} from './handlers';

// Wraps a socket event handler with shared error handling and ack callback
function registerHandler<T>(
  socket: Socket,
  event: string,
  handler: (payload: any) => Promise<object>
): void {
  socket.on(event, async (payload: T, ack?: (res: unknown) => void) => {
    try {
      ack?.(await handler(payload));
    } catch (err) {
      console.error(`${event} error:`, err);
      ack?.({ ok: false, error: `Failed to handle ${event}` });
    }
  });
}

export function setupSocketServer(httpServer: http.Server): Server {
  const io = new Server(httpServer, {
    path: '/ws',
    cors: {
      origin: '*',
    },
  });
  
  // JWT-handshake before connection is approved
  io.use(async (socket, next) => {
    const rawToken =
      socket.handshake.auth?.token || socket.handshake.headers.authorization;

    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      next(new Error('Unauthorized: missing token'));
      return;
    }

    const token = rawToken.startsWith('Bearer ')
      ? rawToken.slice(7)
      : rawToken;

    try {
      const user = await verifyKeycloakToken(token);
      socket.data.user = user;
      next();
    } catch (err) {
      console.error('WebSocket auth error:', err);
      next(new Error('Unauthorized: invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as AuthUser;
    console.log(`Socket connected: ${socket.id} (user: ${user.sub})`);

    registerHandler(socket, 'room:join', (p) => handleRoomJoin(io, socket, user, p));
    registerHandler(socket, 'game:start', (p) => handleGameStart(io, socket, user, p));
    registerHandler(socket, 'game:action', (p) => handleGameAction(io, socket, user, p));
    registerHandler(socket, 'game:state', (p) => handleGameState(socket, p));

    socket.on('disconnect', (reason) => {
      console.log(`Socket disconnected: ${socket.id} (user: ${user.sub}, reason: ${reason})`);
    });
  });

  return io;
}