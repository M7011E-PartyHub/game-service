import { PlayerRanking, PublicGameState } from '../types';
import { TriviaState } from './questions';

const BASE_POINTS = 500;
const MAX_SPEED_BONUS = 500;

// Calculates points for a correct answer: 500 base + up to 500 speed bonus
export function calculatePoints(
  answeredAt: number,
  questionStartedAt: number,
  questionDurationMs: number
): number {
  const deadline = questionStartedAt + questionDurationMs;
  const remainingMs = Math.max(0, deadline - answeredAt);
  const speedRatio = Math.min(1, remainingMs / questionDurationMs);
  return BASE_POINTS + Math.round(speedRatio * MAX_SPEED_BONUS);
}

// Grades all players' answers for the current question and updates state.scores
export function gradeCurrentQuestion(state: TriviaState) {
  const question = state.questions[state.currentQuestionIndex];

  return state.players.map((player) => {
    const answer = state.answers[player.playerId];
    const isCorrect = answer?.choiceIndex === question.correctIndex;
    let pointsEarned = 0;

    if (isCorrect && answer) {
      pointsEarned = calculatePoints(
        answer.answeredAt,
        state.questionStartedAt,
        state.questionDurationMs
      );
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
}

// Sorts players by highest score and assigns ranks
export function computeRankings(state: TriviaState): PlayerRanking[] {
  return [...state.players]
    .map((p) => ({
      playerId: p.playerId,
      nickname: p.nickname,
      score: state.scores[p.playerId] ?? 0,
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}

// Builds the safe question object sent to clients
export function buildQuestionPayload(state: TriviaState) {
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

// Converts internal Redis state into the public view returned to clients
export function toPublicState(state: TriviaState, gameType: string): PublicGameState {
  return {
    roomCode: state.roomCode,
    gameType,
    phase: state.phase,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    rankings: computeRankings(state),
    data: {
      questionIndex: state.currentQuestionIndex,
      totalQuestions: state.questions.length,
      currentQuestion:
        state.phase === 'playing' ? buildQuestionPayload(state) : null,
      answeredPlayerIds: Object.keys(state.answers),
    },
  };
}