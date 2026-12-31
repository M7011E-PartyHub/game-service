import { redis, roomKey, roomPlayersKey } from '../lib/redis';

export interface PlayerInfo {
  playerId: string;
  nickname: string;
  isHost: boolean;
  joinedAt: string;
}

export interface RoomState {
  code: string;
  hostId: string;
  status: string;
  gameType: string;
  maxPlayers: number;
  createdAt: string;
  players: PlayerInfo[];
}

// Loads room metadata and all joined players from Redis in parallel
export async function getRoomState(code: string): Promise<RoomState | null> {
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