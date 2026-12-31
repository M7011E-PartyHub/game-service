import { GamePlayer } from '../types';

// A single trivia question with 4 answer choices
export interface TriviaQuestion {
  id: string;
  question: string;
  choices: string[];
  correctIndex: number;
}

// Stores which option a player picked 
export interface PlayerAnswer {
  choiceIndex: number;
  answeredAt: number;
}

// Full internal state saved in Redis under game:{code}:state
export interface TriviaState {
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

// Temporary hardcoded questions for Phase 1
export const HARDCODED_QUESTIONS: TriviaQuestion[] = [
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