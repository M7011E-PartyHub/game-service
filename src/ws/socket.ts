import http from 'http';
import { Server } from 'socket.io';
import { verifyKeycloakToken, AuthUser } from '../middleware/auth';
import { redis, roomKey, roomPlayersKey, touchRoomTtl } from '../lib/redis';
import { getEngine } from '../engine/registry';
import {
  ActionResult,
  GameConfig,
  PlayerAction,
  PublicGameState,
} from '../engine/types';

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

const roomTimers = new Map<string, NodeJS.Timeout>();

function clearRoomTimer(code: string): void {
  const existing = roomTimers.get(code);
  if (existing) {
    clearTimeout(existing);
    roomTimers.delete(code);
  }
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

  async function applyActionResult(
    code: string,
    gameType: string,
    result: ActionResult
  ): Promise<void> {
    for (const event of result.events) {
      io.to(code).emit(event.event, event.payload);
    }

    const engine = getEngine(gameType);
    const finished = engine ? await engine.isFinished(code) : false;

    if (finished) {
      clearRoomTimer(code);
      await redis.hset(roomKey(code), 'status', 'finished');
      await touchRoomTtl(code);
      return;
    }

    if (result.nextTimerMs !== undefined) {
      scheduleRoomTimer(code, gameType, result.nextTimerMs);
    }
  }

  function scheduleRoomTimer(
    code: string,
    gameType: string,
    delayMs: number
  ): void {
    clearRoomTimer(code);

    const timer = setTimeout(async () => {
      roomTimers.delete(code);
      const engine = getEngine(gameType);
      if (!engine?.onTimerExpired) {
        return;
      }

      try {
        const result = await engine.onTimerExpired(code);
        if (result) {
          await applyActionResult(code, gameType, result);
        }
      } catch (err) {
        console.error(`Timer callback error for room ${code}:`, err);
      }
    }, delayMs);

    roomTimers.set(code, timer);
  }
  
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

    socket.on(
      'game:start',
      async (
        payload: { code?: string; config?: GameConfig },
        ack?: (res: { ok: boolean; error?: string; state?: PublicGameState }) => void
      ) => {
        const code = (payload?.code || socket.data.roomCode)?.trim().toUpperCase();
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
          if (room.hostId !== user.sub) {
            ack?.({ ok: false, error: 'Only the host can start the game' });
            return;
          }
          if (room.status !== 'lobby') {
            ack?.({ ok: false, error: 'Game has already started' });
            return;
          }

          const engine = getEngine(room.gameType);
          if (!engine) {
            ack?.({ ok: false, error: `Unsupported gameType: ${room.gameType}` });
            return;
          }

          await redis.hset(roomKey(code), 'status', 'playing');
          await touchRoomTtl(code);

          const players = room.players.map((p) => ({
            playerId: p.playerId,
            nickname: p.nickname,
            isHost: p.isHost,
          }));

          const result = await engine.init(code, players, payload?.config);
          if (!result.accepted) {
            ack?.({ ok: false, error: result.error });
            return;
          }

          await applyActionResult(code, room.gameType, result);
          ack?.({ ok: true, state: result.state });
        } catch (err) {
          console.error('game:start error:', err);
          ack?.({ ok: false, error: 'Failed to start game' });
        }
      }
    );

    socket.on(
      'game:action',
      async (
        payload: { code?: string; action?: PlayerAction },
        ack?: (res: { ok: boolean; error?: string; state?: PublicGameState }) => void
      ) => {
        const code = (payload?.code || socket.data.roomCode)?.trim().toUpperCase();
        if (!code || !payload?.action) {
          ack?.({ ok: false, error: 'Room code and action are required' });
          return;
        }

        try {
          const room = await getRoomState(code);
          if (!room) {
            ack?.({ ok: false, error: 'Room not found' });
            return;
          }
          if (room.status !== 'playing') {
            ack?.({ ok: false, error: 'Game is not currently playing' });
            return;
          }

          const isMember = room.players.some((p) => p.playerId === user.sub);
          if (!isMember) {
            ack?.({ ok: false, error: 'Player is not a member of this room' });
            return;
          }

          const engine = getEngine(room.gameType);
          if (!engine) {
            ack?.({ ok: false, error: `Unsupported gameType: ${room.gameType}` });
            return;
          }

          const result = await engine.onPlayerAction(code, user.sub, payload.action);
          if (!result.accepted) {
            ack?.({ ok: false, error: result.error });
            return;
          }

          await applyActionResult(code, room.gameType, result);
          ack?.({ ok: true, state: result.state });
        } catch (err) {
          console.error('game:action error:', err);
          ack?.({ ok: false, error: 'Failed to process action' });
        }
      }
    );

    socket.on(
      'game:state',
      async (
        payload: { code?: string },
        ack?: (res: { ok: boolean; error?: string; state?: PublicGameState | null }) => void
      ) => {
        const code = (payload?.code || socket.data.roomCode)?.trim().toUpperCase();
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

          const engine = getEngine(room.gameType);
          const state = engine ? await engine.getState(code) : null;
          ack?.({ ok: true, state });
        } catch (err) {
          console.error('game:state error:', err);
          ack?.({ ok: false, error: 'Failed to fetch game state' });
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