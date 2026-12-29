import { redis, touchRoomTtl } from '../lib/redis';
import { config } from '../config';

export const gameStateKey = (code: string) =>
  `game:${code.toUpperCase()}:state`;

export async function saveGameState<T>(code: string, state: T): Promise<void> {
  await redis.set(
    gameStateKey(code),
    JSON.stringify(state),
    'EX',
    config.roomTtlSeconds
  );
  await touchRoomTtl(code);
}

export async function loadGameState<T>(code: string): Promise<T | null> {
  const raw = await redis.get(gameStateKey(code));
  if (!raw) {
    return null;
  }
  return JSON.parse(raw) as T;
}

export async function deleteGameState(code: string): Promise<void> {
  await redis.del(gameStateKey(code));
}