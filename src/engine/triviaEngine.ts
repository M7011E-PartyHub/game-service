import {
  ActionResult,
  GameConfig,
  GameEngine,
  GameEvent,
  GamePlayer,
  PlayerAction,
  PlayerRanking,
  PublicGameState,
} from './types';
import { loadGameState, saveGameState } from './stateStore';

interface TriviaQuestion {
  id: string;
  question: string;
  choices: string[];
  correctIndex: number;
}

interface PlayerAnswer {
  choiceIndex: number;
  answeredAt: number;
}

interface TriviaState {
  roomCode: string;
  phase: 'playing' | 'round_result' | 'finished';
  players: GamePlayer[];
  scores: Record<string, number>;
  questions: TriviaQuestion[];
  currentQuestionIndex: number;
  questionStartedAt: number;
  questionDurationMs: number;
  roundResultDurationMs: number;
  answers: Record<string, PlayerAnswer>;
  startedAt: string;
  finishedAt?: string;
}

const DEFAULT_QUESTION_DURATION_MS = 15_000;
const DEFAULT_ROUND_RESULT_DURATION_MS = 3_000;
const BASE_POINTS = 500;
const MAX_SPEED_BONUS = 500;

const HARDCODED_QUESTIONS: TriviaQuestion[] = [
  {
    id: 'q1',
    question: 'What is the capital of France?',
    choices: ['London', 'Berlin', 'Paris', 'Madrid'],
    correctIndex: 2,
  },
  {
    id: 'q2',
    question: 'What is the capital of Japan?',
    choices: ['Seoul', 'Tokyo', 'Beijing', 'Bangkok'],
    correctIndex: 1,
  },
  {
    id: 'q3',
    question: 'What is the capital of Sweden?',
    choices: ['Oslo', 'Copenhagen', 'Helsinki', 'Stockholm'],
    correctIndex: 3,
  },
  {
    id: 'q4',
    question: 'What is the capital of Italy?',
    choices: ['Rome', 'Milan', 'Venice', 'Naples'],
    correctIndex: 0,
  },
  {
    id: 'q5',
    question: 'What is the capital of Australia?',
    choices: ['Sydney', 'Melbourne', 'Canberra', 'Perth'],
    correctIndex: 2,
  },
];

export class TriviaEngine implements GameEngine {
  readonly gameType = 'trivia';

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

    const publicState = this.toPublicState(state);
    return {
      accepted: true,
      state: publicState,
      events: [
        { event: 'game:started', payload: publicState },
        { event: 'trivia:question', payload: this.buildQuestionPayload(state) },
      ],
      nextTimerMs: questionDurationMs,
    };
  }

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
    if (state.phase !== 'playing') {
      return { accepted: false, error: 'Not accepting answers right now', events: [] };
    }
    if (action.type !== 'answer') {
      return { accepted: false, error: `Unknown action type: ${action.type}`, events: [] };
    }

    const isPlayer = state.players.some((p) => p.playerId === playerId);
    if (!isPlayer) {
      return { accepted: false, error: 'Player is not in this game', events: [] };
    }
    if (state.answers[playerId]) {
      return { accepted: false, error: 'Player already answered this question', events: [] };
    }

    const choiceIndex = action.payload?.choiceIndex;
    const currentQuestion = state.questions[state.currentQuestionIndex];
    if (
      typeof choiceIndex !== 'number' ||
      !Number.isInteger(choiceIndex) ||
      choiceIndex < 0 ||
      choiceIndex >= currentQuestion.choices.length
    ) {
      return { accepted: false, error: 'Invalid choiceIndex', events: [] };
    }

    state.answers[playerId] = {
      choiceIndex,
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

    const allAnswered = Object.keys(state.answers).length >= state.players.length;
    if (allAnswered) {
      return this.finishCurrentQuestion(state, events);
    }

    await saveGameState(code, state);
    return {
      accepted: true,
      state: this.toPublicState(state),
      events,
    };
  }

  async onTimerExpired(roomCode: string): Promise<ActionResult | null> {
    const code = roomCode.toUpperCase();
    const state = await loadGameState<TriviaState>(code);
    if (!state || state.phase === 'finished') {
      return null;
    }

    if (state.phase === 'playing') {
      return this.finishCurrentQuestion(state, []);
    }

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
      state: this.toPublicState(state),
      events: [
        { event: 'trivia:question', payload: this.buildQuestionPayload(state) },
      ],
      nextTimerMs: state.questionDurationMs,
    };
  }

  async getState(roomCode: string): Promise<PublicGameState | null> {
    const state = await loadGameState<TriviaState>(roomCode.toUpperCase());
    if (!state) {
      return null;
    }
    return this.toPublicState(state);
  }

  async isFinished(roomCode: string): Promise<boolean> {
    const state = await loadGameState<TriviaState>(roomCode.toUpperCase());
    return state?.phase === 'finished';
  }

  private async finishCurrentQuestion(
    state: TriviaState,
    existingEvents: GameEvent[]
  ): Promise<ActionResult> {
    const question = state.questions[state.currentQuestionIndex];
    const deadline = state.questionStartedAt + state.questionDurationMs;

    const roundResults = state.players.map((player) => {
      const answer = state.answers[player.playerId];
      const isCorrect = answer?.choiceIndex === question.correctIndex;
      let pointsEarned = 0;

      if (isCorrect && answer) {
        const remainingMs = Math.max(0, deadline - answer.answeredAt);
        const speedRatio = Math.min(1, remainingMs / state.questionDurationMs);
        pointsEarned = BASE_POINTS + Math.round(speedRatio * MAX_SPEED_BONUS);
        state.scores[player.playerId] =
          (state.scores[player.playerId] ?? 0) + pointsEarned;
      }

      return {
        playerId: player.playerId,
        nickname: player.nickname,
        choiceIndex: answer?.choiceIndex ?? null,
        correct: isCorrect,
        pointsEarned,
        totalScore: state.scores[player.playerId] ?? 0,
      };
    });

    const roundEvent: GameEvent = {
      event: 'trivia:round_result',
      payload: {
        questionIndex: state.currentQuestionIndex,
        totalQuestions: state.questions.length,
        correctIndex: question.correctIndex,
        results: roundResults,
        rankings: this.computeRankings(state),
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
      state: this.toPublicState(state),
      events: [...existingEvents, roundEvent],
      nextTimerMs: state.roundResultDurationMs,
    };
  }

  private async finishGame(
    state: TriviaState,
    existingEvents: GameEvent[]
  ): Promise<ActionResult> {
    state.phase = 'finished';
    state.finishedAt = new Date().toISOString();
    await saveGameState(state.roomCode, state);

    const rankings = this.computeRankings(state);
    const publicState = this.toPublicState(state);

    return {
      accepted: true,
      state: publicState,
      events: [
        ...existingEvents,
        {
          event: 'game:finished',
          payload: {
            roomCode: state.roomCode,
            gameType: this.gameType,
            startedAt: state.startedAt,
            finishedAt: state.finishedAt,
            rankings,
          },
        },
      ],
    };
  }

  private computeRankings(state: TriviaState): PlayerRanking[] {
    const sorted = [...state.players]
      .map((p) => ({
        playerId: p.playerId,
        nickname: p.nickname,
        score: state.scores[p.playerId] ?? 0,
      }))
      .sort((a, b) => b.score - a.score);

    return sorted.map((entry, idx) => ({
      ...entry,
      rank: idx + 1,
    }));
  }

  private buildQuestionPayload(state: TriviaState) {
    const q = state.questions[state.currentQuestionIndex];
    return {
      questionIndex: state.currentQuestionIndex,
      totalQuestions: state.questions.length,
      id: q.id,
      question: q.question,
      choices: q.choices,
      startedAt: state.questionStartedAt,
      durationMs: state.questionDurationMs,
    };
  }

  private toPublicState(state: TriviaState): PublicGameState {
    const rankings = this.computeRankings(state);
    return {
      roomCode: state.roomCode,
      gameType: this.gameType,
      phase: state.phase,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      rankings,
      data: {
        questionIndex: state.currentQuestionIndex,
        totalQuestions: state.questions.length,
        currentQuestion:
          state.phase === 'playing' ? this.buildQuestionPayload(state) : null,
        answeredPlayerIds: Object.keys(state.answers),
      },
    };
  }
}
