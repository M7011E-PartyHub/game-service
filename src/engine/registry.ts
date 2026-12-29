import { GameEngine } from './types';

const engines = new Map<string, GameEngine>();

export function registerEngine(engine: GameEngine): void {
  engines.set(engine.gameType.toLowerCase(), engine);
}

export function getEngine(gameType: string): GameEngine | undefined {
  return engines.get(gameType.toLowerCase());
}

export function listRegisteredGameTypes(): string[] {
  return Array.from(engines.keys());
}