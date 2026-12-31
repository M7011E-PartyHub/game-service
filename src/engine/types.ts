export interface GamePlayer {
  playerId: string;
  nickname: string;
  isHost: boolean;
}

export interface GameConfig {
  questionDurationMs?: number;
  [key: string]: unknown;
}

export interface PlayerAction {
  type: string;
  payload?: Record<string, unknown>;
}

export interface PlayerRanking {
  playerId: string;
  nickname: string;
  score: number;
  rank: number;
}

export interface GameEvent {
  event: string;
  payload: unknown;
}

export interface PublicGameState {
  roomCode: string;
  gameType: string;
  phase: 'playing' | 'round_result' | 'finished';
  startedAt: string;
  finishedAt?: string;
  rankings?: PlayerRanking[];
  data: Record<string, unknown>;
}

export interface ActionResult {
  accepted: boolean;
  error?: string;
  state?: PublicGameState;
  events: GameEvent[];
  nextTimerMs?: number;
}

export interface GameEngine {
  readonly gameType: string;

  init(
    roomCode: string,
    players: GamePlayer[],
    config?: GameConfig
  ): Promise<ActionResult>;

  onPlayerAction(
    roomCode: string,
    playerId: string,
    action: PlayerAction
  ): Promise<ActionResult>;

  onTimerExpired?(roomCode: string): Promise<ActionResult | null>;

  getState(roomCode: string): Promise<PublicGameState | null>;

  isFinished(roomCode: string): Promise<boolean>;
}