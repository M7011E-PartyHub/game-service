import http from 'http';
import { Server } from 'socket.io';
import { verifyKeycloakToken, AuthUser } from '../middleware/auth';
import { redis, roomKey, roomPlayersKey, touchRoomTtl } from '../lib/redis';

interface PlayerInfo {
  playerId: string;
  nickname: string;
  isHost: boolean;
  joinedAt: string;
}

interface RoomState {
  code: string;
  hostId: string;
  status: string;
  gameType: string;
  maxPlayers: number;
  createdAt: string;
  players: PlayerInfo[];
}

async function getRoomState(code: string): Promise<RoomState | null> {
  const [roomData, playersRaw] = await Promise.all([
    redis.hgetall(roomKey(code)),
    redis.hgetall(roomPlayersKey(code)),
  ]);

  if (!roomData || Object.keys(roomData).length === 0) {
    return null;
  }

  const players: PlayerInfo[] = Object.values(playersRaw).map((raw) =>
    JSON.parse(raw)
  );

  return {
    code,
    hostId: roomData.hostId,
    status: roomData.status,
    gameType: roomData.gameType,
    maxPlayers: Number(roomData.maxPlayers),
    createdAt: roomData.createdAt,
    players,
  };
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

    socket.on(
      'room:join',
      async (
        payload: { code?: string },
        ack?: (res: { ok: boolean; error?: string; room?: RoomState }) => void
      ) => {
        const code = payload?.code?.trim().toUpperCase();
        if (!code) {
          ack?.({ ok: false, error: 'Room code is required' });
          return;
        }

        try {
          const room = await getRoomState(code);
          if (!room) {
            ack?.({ ok: false, error: 'Room not found' });
            return;
          }

          const isMember = room.players.some((p) => p.playerId === user.sub);
          if (!isMember) {
            ack?.({ ok: false, error: 'Player is not a member of this room' });
            return;
          }

          await socket.join(code);
          socket.data.roomCode = code;
          await touchRoomTtl(code);

          //  Send updated lobby-state for all in room
          io.to(code).emit('lobby:updated', room);
          ack?.({ ok: true, room });
        } catch (err) {
          console.error('room:join error:', err);
          ack?.({ ok: false, error: 'Failed to join room' });
        }
      }
    );

    socket.on('disconnect', (reason) => {
      console.log(
        `Socket disconnected: ${socket.id} (user: ${user.sub}, reason: ${reason})`
      );
    });
  });

  return io;
}