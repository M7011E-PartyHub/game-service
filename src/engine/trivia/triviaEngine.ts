import {
  ActionResult,
  GameConfig,
  GameEngine,
  GameEvent,
  GamePlayer,
  PlayerAction,
  PublicGameState,
} from '../types';
import { loadGameState, saveGameState } from '../stateStore';
import { HARDCODED_QUESTIONS, TriviaState } from './questions';
import {
  buildQuestionPayload,
  computeRankings,
  gradeCurrentQuestion,
  toPublicState,
} from './scoring';

const DEFAULT_QUESTION_DURATION_MS = 15_000;
const DEFAULT_ROUND_RESULT_DURATION_MS = 3_000;

type AnswerValidation =
  | { ok: true; choiceIndex: number }
  | { ok: false; error: string };

// Checks that the game phase, player, and chosen option are all valid before recording an answer
function validateAnswer(
  state: TriviaState,
  playerId: string,
  action: PlayerAction
): AnswerValidation {
  if (state.phase !== 'playing') {
    return { ok: false, error: 'Not accepting answers right now' };
  }
  if (action.type !== 'answer') {
    return { ok: false, error: `Unknown action type: ${action.type}` };
  }
  if (!state.players.some((p) => p.playerId === playerId)) {
    return { ok: false, error: 'Player is not in this game' };
  }
  if (state.answers[playerId]) {
    return { ok: false, error: 'Player already answered this question' };
  }

  const choiceIndex = action.payload?.choiceIndex;
  const currentQuestion = state.questions[state.currentQuestionIndex];
  if (
    typeof choiceIndex !== 'number' ||
    !Number.isInteger(choiceIndex) ||
    choiceIndex < 0 ||
    choiceIndex >= currentQuestion.choices.length
  ) {
    return { ok: false, error: 'Invalid choiceIndex' };
  }

  return { ok: true, choiceIndex };
}

export class TriviaEngine implements GameEngine {
  readonly gameType = 'trivia';

  // Starts a new trivia match, saves initial state in Redis, and emits question 1
  async init(
    roomCode: string,
    players: GamePlayer[],
    config?: GameConfig
  ): Promise<ActionResult> {
    const code = roomCode.toUpperCase();
    const now = Date.now();

    const questionDurationMs =
      typeof config?.questionDurationMs === 'number' && config.questionDurationMs > 0
        ? config.questionDurationMs
        : DEFAULT_QUESTION_DURATION_MS;

    const roundResultDurationMs =
      typeof config?.roundResultDurationMs === 'number' && config.roundResultDurationMs > 0
        ? config.roundResultDurationMs
        : DEFAULT_ROUND_RESULT_DURATION_MS;

    // Start everyone at 0 points
    const scores: Record<string, number> = {};
    for (const p of players) {
      scores[p.playerId] = 0;
    }

    const state: TriviaState = {
      roomCode: code,
      phase: 'playing',
      players,
      scores,
      questions: HARDCODED_QUESTIONS,
      currentQuestionIndex: 0,
      questionStartedAt: now,
      questionDurationMs,
      roundResultDurationMs,
      answers: {},
      startedAt: new Date(now).toISOString(),
    };

    await saveGameState(code, state);

    const publicState = toPublicState(state, this.gameType);
    return {
      accepted: true,
      state: publicState,
      events: [
        { event: 'game:started', payload: publicState },
        { event: 'trivia:question', payload: buildQuestionPayload(state) },
      ],
      nextTimerMs: questionDurationMs,
    };
  }

  // Handles an incoming answer from a player
  async onPlayerAction(
    roomCode: string,
    playerId: string,
    action: PlayerAction
  ): Promise<ActionResult> {
    const code = roomCode.toUpperCase();
    const state = await loadGameState<TriviaState>(code);
    if (!state) {
      return { accepted: false, error: 'Game not found', events: [] };
    }

    const check = validateAnswer(state, playerId, action);
    if (!check.ok) {
      return { accepted: false, error: check.error, events: [] };
    }

    // Record the answer with the server's clock
    state.answers[playerId] = {
      choiceIndex: check.choiceIndex,
      answeredAt: Date.now(),
    };

    const events: GameEvent[] = [
      {
        event: 'trivia:answer_received',
        payload: {
          playerId,
          answeredCount: Object.keys(state.answers).length,
          totalPlayers: state.players.length,
        },
      },
    ];

    // If everyone has answered, grade instead of waiting for the timer
    if (Object.keys(state.answers).length >= state.players.length) {
      return this.finishCurrentQuestion(state, events);
    }

    await saveGameState(code, state);
    return {
      accepted: true,
      state: toPublicState(state, this.gameType),
      events,
    };
  }

  // When the active question timer or pause timer expires
  async onTimerExpired(roomCode: string): Promise<ActionResult | null> {
    const code = roomCode.toUpperCase();
    const state = await loadGameState<TriviaState>(code);
    if (!state || state.phase === 'finished') return null;

    // Question time ran out / grade the round
    if (state.phase === 'playing') {
      return this.finishCurrentQuestion(state, []);
    }

    // Pause between questions ended / advance to next question or finish
    const nextIndex = state.currentQuestionIndex + 1;
    if (nextIndex >= state.questions.length) {
      return this.finishGame(state, []);
    }

    state.phase = 'playing';
    state.currentQuestionIndex = nextIndex;
    state.questionStartedAt = Date.now();
    state.answers = {};

    await saveGameState(code, state);

    return {
      accepted: true,
      state: toPublicState(state, this.gameType),
      events: [{ event: 'trivia:question', payload: buildQuestionPayload(state) }],
      nextTimerMs: state.questionDurationMs,
    };
  }

  async getState(roomCode: string): Promise<PublicGameState | null> {
    const state = await loadGameState<TriviaState>(roomCode.toUpperCase());
    return state ? toPublicState(state, this.gameType) : null;
  }

  async isFinished(roomCode: string): Promise<boolean> {
    const state = await loadGameState<TriviaState>(roomCode.toUpperCase());
    return state?.phase === 'finished';
  }

  // Grades the round, emits trivia:round_result, and schedules either pause or game end
  private async finishCurrentQuestion(
    state: TriviaState,
    existingEvents: GameEvent[]
  ): Promise<ActionResult> {
    const question = state.questions[state.currentQuestionIndex];
    const roundResults = gradeCurrentQuestion(state);

    const roundEvent: GameEvent = {
      event: 'trivia:round_result',
      payload: {
        questionIndex: state.currentQuestionIndex,
        totalQuestions: state.questions.length,
        correctIndex: question.correctIndex,
        results: roundResults,
        rankings: computeRankings(state),
      },
    };

    const isLastQuestion = state.currentQuestionIndex >= state.questions.length - 1;
    if (isLastQuestion) {
      return this.finishGame(state, [...existingEvents, roundEvent]);
    }

    state.phase = 'round_result';
    await saveGameState(state.roomCode, state);

    return {
      accepted: true,
      state: toPublicState(state, this.gameType),
      events: [...existingEvents, roundEvent],
      nextTimerMs: state.roundResultDurationMs,
    };
  }

  // Marks the match as finished and emits final rankings
  private async finishGame(
    state: TriviaState,
    existingEvents: GameEvent[]
  ): Promise<ActionResult> {
    state.phase = 'finished';
    state.finishedAt = new Date().toISOString();
    await saveGameState(state.roomCode, state);

    return {
      accepted: true,
      state: toPublicState(state, this.gameType),
      events: [
        ...existingEvents,
        {
          event: 'game:finished',
          payload: {
            roomCode: state.roomCode,
            gameType: this.gameType,
            startedAt: state.startedAt,
            finishedAt: state.finishedAt,
            rankings: computeRankings(state),
          },
        },
      ],
    };
  }
}