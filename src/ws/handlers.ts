import { Server, Socket } from 'socket.io';
import { AuthUser } from '../middleware/auth';
import { redis, roomKey, touchRoomTtl } from '../lib/redis';
import { getEngine } from '../engine/registry';
import { ActionResult, GameConfig, PlayerAction } from '../engine/types';
import { getRoomState, RoomState } from './roomHelper';
import { clearRoomTimer, scheduleRoomTimer } from './timers';

type RoomLookup =
  | { ok: true; code: string; room: RoomState }
  | { ok: false; error: string };

// Validate the room code and fetch the room from Redis
async function loadRoom(rawCode: string | undefined): Promise<RoomLookup> {
  const code = rawCode?.trim().toUpperCase();
  if (!code) return { ok: false, error: 'Room code is required' };

  const room = await getRoomState(code);
  if (!room) return { ok: false, error: 'Room not found' };
    
  return { ok: true, code, room };
}

// Broadcasts engine events to the room and updates room status or countdown timer
async function applyActionResult(
  io: Server,
  code: string,
  gameType: string,
  result: ActionResult
): Promise<void> {
  for (const evt of result.events) {
    io.to(code).emit(evt.event, evt.payload);
  }

  const engine = getEngine(gameType);
  const finished = engine ? await engine.isFinished(code) : false;

  if (finished) {
    clearRoomTimer(code);
    await redis.hset(roomKey(code), 'status', 'finished');
    await touchRoomTtl(code);
    return;
  }

  // Schedule next timer tick if the game engine requested a countdown
  if (result.nextTimerMs !== undefined) {
    scheduleRoomTimer(code, result.nextTimerMs, async () => {
      const currentEngine = getEngine(gameType);
      if (!currentEngine?.onTimerExpired) return;

      const timerResult = await currentEngine.onTimerExpired(code);
      if (timerResult) {
        await applyActionResult(io, code, gameType, timerResult);
      }
    });
  }
}

// Join a room's Socket.IO channel
export async function handleRoomJoin(
  io: Server,
  socket: Socket,
  user: AuthUser,
  payload?: { code?: string }
) {
  const lookup = await loadRoom(payload?.code);
  if (!lookup.ok) return lookup;

  const { code, room } = lookup;
  const isMember = room.players.some((p) => p.playerId === user.sub);
  if (!isMember) {
    return { ok: false, error: 'Player is not a member of this room' };
  }

  await socket.join(code);
  socket.data.roomCode = code;
  await touchRoomTtl(code);

  io.to(code).emit('lobby:updated', room);
  return { ok: true, room };
}

// Start the game (host only)
export async function handleGameStart(
  io: Server,
  socket: Socket,
  user: AuthUser,
  payload?: { code?: string; config?: GameConfig }
) {
  const lookup = await loadRoom(payload?.code || socket.data.roomCode);
  if (!lookup.ok) return lookup;

  const { code, room } = lookup;
  if (room.hostId !== user.sub) {
    return { ok: false, error: 'Only the host can start the game' };
  }
  if (room.status !== 'lobby') {
    return { ok: false, error: 'Game has already started' };
  }

  const engine = getEngine(room.gameType);
  if (!engine) {
    return { ok: false, error: `Unsupported gameType: ${room.gameType}` };
  }

  await redis.hset(roomKey(code), 'status', 'playing');
  await touchRoomTtl(code);

  const players = room.players.map(({ playerId, nickname, isHost }) => ({
    playerId,
    nickname,
    isHost,
  }));

  const result = await engine.init(code, players, payload?.config);
  if (!result.accepted) return { ok: false, error: result.error };

  await applyActionResult(io, code, room.gameType, result);
  return { ok: true, state: result.state };
}

// Submit a player action 
export async function handleGameAction(
  io: Server,
  socket: Socket,
  user: AuthUser,
  payload?: { code?: string; action?: PlayerAction }
) {
  if (!payload?.action) {
    return { ok: false, error: 'Action is required' };
  }

  const lookup = await loadRoom(payload?.code || socket.data.roomCode);
  if (!lookup.ok) return lookup;

  const { code, room } = lookup;
  if (room.status !== 'playing') {
    return { ok: false, error: 'Game is not currently playing' };
  }

  const isMember = room.players.some((p) => p.playerId === user.sub);
  if (!isMember) {
    return { ok: false, error: 'Player is not a member of this room' };
  }

  const engine = getEngine(room.gameType);
  if (!engine) {
    return { ok: false, error: `Unsupported gameType: ${room.gameType}` };
  }

  const result = await engine.onPlayerAction(code, user.sub, payload.action);
  if (!result.accepted) return { ok: false, error: result.error };

  await applyActionResult(io, code, room.gameType, result);
  return { ok: true, state: result.state };
}

// Fetch the current public game state
export async function handleGameState(
  socket: Socket,
  payload?: { code?: string }
) {
  const lookup = await loadRoom(payload?.code || socket.data.roomCode);
  if (!lookup.ok) return lookup;

  const engine = getEngine(lookup.room.gameType);
  const state = engine ? await engine.getState(lookup.code) : null;
  return { ok: true, state };
}