export type GameMode = 'FREEFORM' | 'CATEGORY' | 'HARDCORE';

export type GamePhase =
  | 'LOBBY'
  | 'PREP'
  | 'CONTROVERSY_CHECK'
  | 'MONOLOGUE'
  | 'CROSS_EXAM'
  | 'FINAL_VERDICT'
  | 'GAME_OVER';

export type VoteChoice = 'AGREE' | 'DISAGREE';

export interface Player {
  id: string;
  name: string;
  isHost: boolean;
  isDummy?: boolean;
  score: number;
  hasCurveball: boolean;
  /** Turn number at which this player's curveball immunity expires (inclusive). Null if not immune. */
  curveballImmuneUntilTurn: number | null;
}

export interface TurnSummary {
  turnNumber: number;
  speakerId: string;
  speakerName: string;
  take: string;
  skipped: boolean;
  skipReason?: string;
  flipsCount: number;
  coSignerId: string | null;
  coSignerBonusAwarded: boolean;
  curveballTriggeredBy: string | null;
  curveballPrompt: string | null;
}

export interface LogEntry {
  id: string;
  timestamp: number;
  message: string;
}

export interface TimerConfig {
  prepMs: number;
  monologueMs: number;
  crossExamMs: number;
}

export interface RoomState {
  roomCode: string;
  phase: GamePhase;
  mode: GameMode;
  players: Player[];
  /** Index into `players` for the current speaker */
  speakerIndex: number;
  /** Total speaker turns started (increments each time we move to a new speaker) */
  turnNumber: number;
  /** Number of full table rotations before GAME_OVER (default 1) */
  totalRounds: number;
  /** Host-configurable phase durations */
  timers: TimerConfig;
  /** 1 for initial attempt, 2 for Mulligan retry */
  attempt: 1 | 2;
  /** Assigned category (CATEGORY mode) or pre-written take (HARDCORE mode) */
  prompt: string | null;
  /** The speaker's submitted take */
  currentTake: string;
  /** Initial votes during CONTROVERSY_CHECK keyed by voter playerId */
  initialVotes: Record<string, VoteChoice>;
  /** Player ID of the lone AGREE voter in CONTROVERSY_CHECK, if initialAgreeCount === 1 */
  coSignerId: string | null;
  /** Final votes during FINAL_VERDICT keyed by eligible voter playerId */
  finalVotes: Record<string, VoteChoice>;
  /** Curveball state for the current speaker's MONOLOGUE */
  curveballTriggeredBy: string | null;
  curveballPrompt: string | null;
  /** Timestamp-based timers */
  phaseStartedAt: number | null;
  phaseEndsAt: number | null;
  /** Summary of the most recently completed or skipped turn */
  lastTurnSummary: TurnSummary | null;
  /** Chronological action/event log */
  eventLog: LogEntry[];
  /** Monotonic version counter for sync conflict resolution */
  version: number;
}

export type GameAction =
  | { type: 'JOIN_ROOM'; playerId: string; name: string; isDummy?: boolean; now?: number }
  | { type: 'REMOVE_PLAYER'; playerId: string; targetPlayerId: string; now?: number }
  | { type: 'SELECT_MODE'; playerId: string; mode: GameMode; now?: number }
  | { type: 'SET_TOTAL_ROUNDS'; playerId: string; totalRounds: number; now?: number }
  | { type: 'SET_TIMERS'; playerId: string; timers: Partial<TimerConfig>; now?: number }
  | { type: 'START_GAME'; playerId: string; now?: number }
  | { type: 'SUBMIT_TAKE'; playerId: string; take?: string; now?: number }
  | { type: 'CAST_INITIAL_VOTE'; playerId: string; vote: VoteChoice; now?: number }
  | { type: 'END_MONOLOGUE_EARLY'; playerId: string; now?: number }
  | { type: 'TRIGGER_CURVEBALL'; playerId: string; prompt: string; now?: number }
  | { type: 'CAST_FINAL_VOTE'; playerId: string; vote: VoteChoice; now?: number }
  | { type: 'FORCE_EXPIRE_TIMER'; now?: number }
  | { type: 'SKIP_CURVEBALL_GRACE'; now?: number }
  | { type: 'END_GAME'; playerId: string; now?: number }
  | { type: 'RESET_ROOM'; now?: number };
