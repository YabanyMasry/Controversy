import { CATEGORIES, HARDCORE_TAKES } from '../data/prompts';
import type {
  GameAction,
  GameMode,
  LogEntry,
  Player,
  RoomState,
  TurnSummary,
} from '../types/game';

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 10;
export const PREP_DURATION_MS = 10_000;
export const CONTROVERSY_CHECK_DURATION_MS = 30_000;
export const MONOLOGUE_DURATION_MS = 60_000;
export const CURVEBALL_GRACE_MS = 15_000;
export const CROSS_EXAM_DURATION_MS = 30_000;
export const FINAL_VERDICT_DURATION_MS = 30_000;

function pickRandom<T>(items: T[], exclude?: T | null): T {
  const pool = exclude ? items.filter((item) => item !== exclude) : items;
  const source = pool.length > 0 ? pool : items;
  return source[Math.floor(Math.random() * source.length)];
}

function appendLog(log: LogEntry[], message: string, now: number): LogEntry[] {
  const entry: LogEntry = {
    id: `${now}-${log.length}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    message,
  };
  return [...log, entry];
}

function generatePromptForMode(mode: GameMode, previousPrompt?: string | null): {
  prompt: string | null;
  initialTake: string;
} {
  if (mode === 'CATEGORY') {
    return {
      prompt: pickRandom(CATEGORIES, previousPrompt),
      initialTake: '',
    };
  }
  if (mode === 'HARDCORE') {
    const take = pickRandom(HARDCORE_TAKES, previousPrompt);
    return {
      prompt: take,
      initialTake: take,
    };
  }
  return {
    prompt: null,
    initialTake: '',
  };
}

export function isSpeakerCurveballImmune(speaker: Player, turnNumber: number): boolean {
  return (
    speaker.curveballImmuneUntilTurn !== null &&
    turnNumber < speaker.curveballImmuneUntilTurn
  );
}

export function createInitialRoomState(roomCode: string, now = Date.now()): RoomState {
  return {
    roomCode,
    phase: 'LOBBY',
    mode: 'FREEFORM',
    players: [],
    speakerIndex: 0,
    turnNumber: 0,
    totalRounds: 1,
    timers: {
      prepMs: PREP_DURATION_MS,
      monologueMs: MONOLOGUE_DURATION_MS,
      crossExamMs: CROSS_EXAM_DURATION_MS,
    },
    attempt: 1,
    prompt: null,
    currentTake: '',
    initialVotes: {},
    coSignerId: null,
    finalVotes: {},
    curveballTriggeredBy: null,
    curveballPrompt: null,
    phaseStartedAt: null,
    phaseEndsAt: null,
    lastTurnSummary: null,
    eventLog: appendLog([], `Room ${roomCode} created.`, now),
    version: 0,
  };
}

function advanceToNextTurn(
  state: RoomState,
  players: Player[],
  summary: TurnSummary,
  log: LogEntry[],
  now: number
): RoomState {
  const nextTurn = state.turnNumber + 1;
  const totalTurns = players.length * state.totalRounds;

  if (nextTurn >= totalTurns) {
    return {
      ...state,
      players,
      turnNumber: nextTurn,
      phase: 'GAME_OVER',
      phaseStartedAt: null,
      phaseEndsAt: null,
      lastTurnSummary: summary,
      eventLog: appendLog(log, 'All rounds complete. Game Over!', now),
      version: state.version + 1,
    };
  }

  const nextSpeakerIndex = nextTurn % players.length;
  const nextSpeaker = players[nextSpeakerIndex];
  const { prompt, initialTake } = generatePromptForMode(state.mode);

  return {
    ...state,
    players,
    speakerIndex: nextSpeakerIndex,
    turnNumber: nextTurn,
    attempt: 1,
    phase: 'PREP',
    prompt,
    currentTake: initialTake,
    initialVotes: {},
    coSignerId: null,
    finalVotes: {},
    curveballTriggeredBy: null,
    curveballPrompt: null,
    phaseStartedAt: now,
    phaseEndsAt: now + state.timers.prepMs,
    lastTurnSummary: summary,
    eventLog: appendLog(
      log,
      `Turn ${nextTurn + 1}: ${nextSpeaker.name} is now Speaker (PREP, Attempt 1).`,
      now
    ),
    version: state.version + 1,
  };
}

function evaluateControversyCheck(state: RoomState, now: number): RoomState {
  const speaker = state.players[state.speakerIndex];
  const nonSpeakers = state.players.filter((p) => p.id !== speaker.id);
  const nonSpeakerCount = nonSpeakers.length;

  let agreeCount = 0;
  let disagreeCount = 0;
  let loneAgreeVoterId: string | null = null;

  for (const p of nonSpeakers) {
    const vote = state.initialVotes[p.id];
    if (vote === 'AGREE') {
      agreeCount += 1;
      loneAgreeVoterId = p.id;
    } else if (vote === 'DISAGREE') {
      disagreeCount += 1;
    }
  }

  // Majority (> 50%) of non-speakers must vote DISAGREE
  const passed = disagreeCount * 2 > nonSpeakerCount;

  if (passed) {
    const coSignerId = agreeCount === 1 ? loneAgreeVoterId : null;
    const coSignerName = coSignerId
      ? state.players.find((p) => p.id === coSignerId)?.name ?? coSignerId
      : null;

    let log = appendLog(
      state.eventLog,
      `Controversy Check PASSED (${disagreeCount}/${nonSpeakerCount} DISAGREE). Entering MONOLOGUE.`,
      now
    );
    if (coSignerName) {
      log = appendLog(log, `Co-Signer Lock: ${coSignerName} is the lone AGREE voter.`, now);
    }

    return {
      ...state,
      phase: 'MONOLOGUE',
      coSignerId,
      finalVotes: {},
      curveballTriggeredBy: null,
      curveballPrompt: null,
      phaseStartedAt: now,
      phaseEndsAt: now + state.timers.monologueMs,
      eventLog: log,
      version: state.version + 1,
    };
  }

  // Failed Controversy Check -> Mulligan Rule
  if (state.attempt === 1) {
    const nextPrompt =
      state.mode === 'HARDCORE'
        ? generatePromptForMode('HARDCORE', state.prompt)
        : { prompt: state.prompt, initialTake: '' };

    const log = appendLog(
      state.eventLog,
      `Controversy Check FAILED (${disagreeCount}/${nonSpeakerCount} DISAGREE). Mulligan: ${speaker.name} returns to PREP (Attempt 2).`,
      now
    );

    return {
      ...state,
      phase: 'PREP',
      attempt: 2,
      prompt: nextPrompt.prompt,
      currentTake: nextPrompt.initialTake,
      initialVotes: {},
      coSignerId: null,
      phaseStartedAt: now,
      phaseEndsAt: now + state.timers.prepMs,
      eventLog: log,
      version: state.version + 1,
    };
  }

  // Attempt 2 also failed -> skip Speaker's turn
  const summary: TurnSummary = {
    turnNumber: state.turnNumber,
    speakerId: speaker.id,
    speakerName: speaker.name,
    take: state.currentTake,
    skipped: true,
    skipReason: 'Failed Controversy Check on Attempt 2 (Mulligan exhausted)',
    flipsCount: 0,
    coSignerId: null,
    coSignerBonusAwarded: false,
    curveballTriggeredBy: null,
    curveballPrompt: null,
  };

  const log = appendLog(
    state.eventLog,
    `Controversy Check FAILED on Attempt 2 (${disagreeCount}/${nonSpeakerCount} DISAGREE). Skipping ${speaker.name}'s turn.`,
    now
  );

  return advanceToNextTurn(state, state.players, summary, log, now);
}

function resolveFinalVerdict(state: RoomState, now: number): RoomState {
  const speaker = state.players[state.speakerIndex];
  const eligibleVoterIds = new Set(
    state.players
      .filter((p) => p.id !== speaker.id && state.initialVotes[p.id] === 'DISAGREE')
      .map((p) => p.id)
  );

  const flippedVoterIds = new Set<string>();
  for (const voterId of eligibleVoterIds) {
    if (state.finalVotes[voterId] === 'AGREE') {
      flippedVoterIds.add(voterId);
    }
  }

  const flipsCount = flippedVoterIds.size;
  const coSignerBonusAwarded = state.coSignerId !== null && flipsCount >= 1;

  const updatedPlayers = state.players.map((p) => {
    let score = p.score;
    let hasCurveball = p.hasCurveball;

    if (p.id === speaker.id) {
      score += flipsCount;
      // Speaker comeback reload: 0 flips -> reload Curveball
      if (flipsCount === 0) {
        hasCurveball = true;
      }
    } else {
      if (coSignerBonusAwarded && p.id === state.coSignerId) {
        score += 1;
      }
      // Anti-stubbornness reload: voter who flipped DISAGREE -> AGREE gets Curveball
      if (flippedVoterIds.has(p.id)) {
        hasCurveball = true;
      }
    }

    return {
      ...p,
      score,
      hasCurveball,
    };
  });

  let log = appendLog(
    state.eventLog,
    `Final Verdict: ${flipsCount} voter(s) flipped to AGREE. ${speaker.name} +${flipsCount} pt(s).`,
    now
  );

  if (coSignerBonusAwarded && state.coSignerId) {
    const coSignerName =
      state.players.find((p) => p.id === state.coSignerId)?.name ?? state.coSignerId;
    log = appendLog(log, `Co-Signer Bonus: ${coSignerName} +1 pt.`, now);
  }

  if (flipsCount === 0) {
    log = appendLog(log, `Comeback Reload: ${speaker.name} (0 flips) reloaded Curveball.`, now);
  }

  for (const fid of flippedVoterIds) {
    const fName = state.players.find((p) => p.id === fid)?.name ?? fid;
    log = appendLog(log, `Flipper Reload: ${fName} reloaded Curveball.`, now);
  }

  const summary: TurnSummary = {
    turnNumber: state.turnNumber,
    speakerId: speaker.id,
    speakerName: speaker.name,
    take: state.currentTake,
    skipped: false,
    flipsCount,
    coSignerId: state.coSignerId,
    coSignerBonusAwarded,
    curveballTriggeredBy: state.curveballTriggeredBy,
    curveballPrompt: state.curveballPrompt,
  };

  return advanceToNextTurn(state, updatedPlayers, summary, log, now);
}

export function gameReducer(state: RoomState, action: GameAction): RoomState {
  const now = action.now ?? Date.now();

  switch (action.type) {
    case 'JOIN_ROOM': {
      if (state.phase !== 'LOBBY') return state;
      const trimmedName = action.name.trim();
      if (!trimmedName) return state;
      if (state.players.some((p) => p.id === action.playerId)) {
        return state;
      }
      if (state.players.length >= MAX_PLAYERS) {
        return state;
      }

      const newPlayer: Player = {
        id: action.playerId,
        name: trimmedName,
        isHost: state.players.length === 0,
        isDummy: Boolean(action.isDummy),
        score: 0,
        hasCurveball: true,
        curveballImmuneUntilTurn: null,
      };

      const players = [...state.players, newPlayer];
      return {
        ...state,
        players,
        eventLog: appendLog(
          state.eventLog,
          `${trimmedName} joined the lobby${newPlayer.isHost ? ' (Host)' : ''}.`,
          now
        ),
        version: state.version + 1,
      };
    }

    case 'REMOVE_PLAYER': {
      if (state.phase !== 'LOBBY') return state;
      const actor = state.players.find((p) => p.id === action.playerId);
      const target = state.players.find((p) => p.id === action.targetPlayerId);
      if (!target) return state;
      // Only self-leave or Host removing another player is permitted
      const isSelf = action.playerId === action.targetPlayerId;
      if (!isSelf && !actor?.isHost) return state;
      if (target.isHost && !isSelf) return state;

      const remaining = state.players.filter((p) => p.id !== target.id);
      const promoted =
        target.isHost && remaining.length > 0
          ? remaining.map((p, idx) => (idx === 0 ? { ...p, isHost: true } : p))
          : remaining;

      return {
        ...state,
        players: promoted,
        eventLog: appendLog(state.eventLog, `${target.name} left the lobby.`, now),
        version: state.version + 1,
      };
    }

    case 'SELECT_MODE': {
      if (state.phase !== 'LOBBY') return state;
      const actor = state.players.find((p) => p.id === action.playerId);
      if (!actor?.isHost) return state;
      if (state.mode === action.mode) return state;

      return {
        ...state,
        mode: action.mode,
        eventLog: appendLog(state.eventLog, `Game mode set to ${action.mode}.`, now),
        version: state.version + 1,
      };
    }

    case 'SET_TOTAL_ROUNDS': {
      if (state.phase !== 'LOBBY') return state;
      const actor = state.players.find((p) => p.id === action.playerId);
      if (!actor?.isHost) return state;
      const rounds = Math.max(1, Math.floor(action.totalRounds));

      return {
        ...state,
        totalRounds: rounds,
        eventLog: appendLog(state.eventLog, `Total rounds set to ${rounds}.`, now),
        version: state.version + 1,
      };
    }

    case 'SET_TIMERS': {
      if (state.phase !== 'LOBBY') return state;
      const actor = state.players.find((p) => p.id === action.playerId);
      if (!actor?.isHost) return state;

      const nextTimers = {
        prepMs: Math.max(5_000, action.timers.prepMs ?? state.timers.prepMs),
        monologueMs: Math.max(15_000, action.timers.monologueMs ?? state.timers.monologueMs),
        crossExamMs: Math.max(10_000, action.timers.crossExamMs ?? state.timers.crossExamMs),
      };

      return {
        ...state,
        timers: nextTimers,
        eventLog: appendLog(
          state.eventLog,
          `Timers updated: Prep ${Math.round(nextTimers.prepMs / 1000)}s, Monologue ${Math.round(
            nextTimers.monologueMs / 1000
          )}s, Cross-Exam ${Math.round(nextTimers.crossExamMs / 1000)}s.`,
          now
        ),
        version: state.version + 1,
      };
    }

    case 'START_GAME': {
      if (state.phase !== 'LOBBY') return state;
      const actor = state.players.find((p) => p.id === action.playerId);
      if (!actor?.isHost) return state;
      if (state.players.length < MIN_PLAYERS) return state;

      const firstSpeaker = state.players[0];
      const { prompt, initialTake } = generatePromptForMode(state.mode);

      return {
        ...state,
        phase: 'PREP',
        speakerIndex: 0,
        turnNumber: 0,
        attempt: 1,
        prompt,
        currentTake: initialTake,
        initialVotes: {},
        coSignerId: null,
        finalVotes: {},
        curveballTriggeredBy: null,
        curveballPrompt: null,
        phaseStartedAt: now,
        phaseEndsAt: now + state.timers.prepMs,
        lastTurnSummary: null,
        eventLog: appendLog(
          state.eventLog,
          `Game started (${state.mode}, ${state.totalRounds} round(s)). Turn 1: ${firstSpeaker.name} is Speaker (PREP).`,
          now
        ),
        version: state.version + 1,
      };
    }

    case 'SUBMIT_TAKE': {
      if (state.phase !== 'PREP') return state;
      const speaker = state.players[state.speakerIndex];
      if (!speaker || speaker.id !== action.playerId) return state;

      // Voice/Discord-first: FREEFORM & CATEGORY do not require typing a take.
      // HARDCORE uses the system-assigned controversial take.
      const trimmed =
        (action.take ?? '').trim() ||
        (state.mode === 'HARDCORE' ? state.prompt ?? '' : '');

      const logMsg = trimmed
        ? `${speaker.name} is ready with take: "${trimmed}". Entering CONTROVERSY_CHECK.`
        : state.mode === 'CATEGORY' && state.prompt
          ? `${speaker.name} is ready to pitch on mic (Category: ${state.prompt}). Entering CONTROVERSY_CHECK.`
          : `${speaker.name} is ready to pitch their Freeform take on mic. Entering CONTROVERSY_CHECK.`;

      return {
        ...state,
        phase: 'CONTROVERSY_CHECK',
        currentTake: trimmed,
        initialVotes: {},
        coSignerId: null,
        phaseStartedAt: now,
        phaseEndsAt: now + CONTROVERSY_CHECK_DURATION_MS,
        eventLog: appendLog(state.eventLog, logMsg, now),
        version: state.version + 1,
      };
    }

    case 'CAST_INITIAL_VOTE': {
      if (state.phase !== 'CONTROVERSY_CHECK') return state;
      const speaker = state.players[state.speakerIndex];
      if (!speaker || speaker.id === action.playerId) return state;
      const voter = state.players.find((p) => p.id === action.playerId);
      if (!voter) return state;

      const initialVotes = {
        ...state.initialVotes,
        [action.playerId]: action.vote,
      };

      const nonSpeakers = state.players.filter((p) => p.id !== speaker.id);
      const allVoted = nonSpeakers.every((p) => initialVotes[p.id] !== undefined);

      const nextState: RoomState = {
        ...state,
        initialVotes,
        eventLog: appendLog(
          state.eventLog,
          `${voter.name} voted ${action.vote} in Controversy Check.`,
          now
        ),
        version: state.version + 1,
      };

      if (allVoted) {
        return evaluateControversyCheck(nextState, now);
      }

      return nextState;
    }

    case 'END_MONOLOGUE_EARLY': {
      if (state.phase !== 'MONOLOGUE') return state;
      const speaker = state.players[state.speakerIndex];
      if (!speaker || speaker.id !== action.playerId) return state;

      return {
        ...state,
        phase: 'CROSS_EXAM',
        phaseStartedAt: now,
        phaseEndsAt: now + state.timers.crossExamMs,
        eventLog: appendLog(
          state.eventLog,
          `${speaker.name} ended Monologue early. Entering CROSS_EXAM.`,
          now
        ),
        version: state.version + 1,
      };
    }

    case 'TRIGGER_CURVEBALL': {
      if (state.phase !== 'MONOLOGUE') return state;
      const speaker = state.players[state.speakerIndex];
      if (!speaker || speaker.id === action.playerId) return state;

      const caller = state.players.find((p) => p.id === action.playerId);
      if (!caller || !caller.hasCurveball) return state;

      // Only players who voted DISAGREE in Controversy Check can throw a Curveball
      if (state.initialVotes[caller.id] !== 'DISAGREE') {
        return state;
      }

      // Rule 1: 15s grace period
      if (state.phaseStartedAt === null || now - state.phaseStartedAt < CURVEBALL_GRACE_MS) {
        return state;
      }

      // Rule 2: Single-shot lock per speech
      if (state.curveballTriggeredBy !== null) {
        return state;
      }

      // Rule 3: Speaker immunity until full table rotation passes
      if (isSpeakerCurveballImmune(speaker, state.turnNumber)) {
        return state;
      }

      // Curveball prompt is typed by the non-speaker player
      const curveballPrompt = action.prompt.trim();
      if (!curveballPrompt) return state;

      const immuneUntil = state.turnNumber + state.players.length;

      const updatedPlayers = state.players.map((p) => {
        if (p.id === caller.id) {
          return { ...p, hasCurveball: false };
        }
        if (p.id === speaker.id) {
          return { ...p, curveballImmuneUntilTurn: immuneUntil };
        }
        return p;
      });

      return {
        ...state,
        players: updatedPlayers,
        curveballTriggeredBy: caller.id,
        curveballPrompt,
        eventLog: appendLog(
          state.eventLog,
          `CURVEBALL! ${caller.name} sabotaged ${speaker.name}: "${curveballPrompt}"`,
          now
        ),
        version: state.version + 1,
      };
    }

    case 'CAST_FINAL_VOTE': {
      if (state.phase !== 'FINAL_VERDICT') return state;
      const speaker = state.players[state.speakerIndex];
      if (!speaker || speaker.id === action.playerId) return state;
      if (state.initialVotes[action.playerId] !== 'DISAGREE') return state;

      const voter = state.players.find((p) => p.id === action.playerId);
      if (!voter) return state;

      const finalVotes = {
        ...state.finalVotes,
        [action.playerId]: action.vote,
      };

      const eligibleVoters = state.players.filter(
        (p) => p.id !== speaker.id && state.initialVotes[p.id] === 'DISAGREE'
      );
      const allEligibleVoted = eligibleVoters.every((p) => finalVotes[p.id] !== undefined);

      const nextState: RoomState = {
        ...state,
        finalVotes,
        eventLog: appendLog(
          state.eventLog,
          `${voter.name} cast Final Verdict: ${action.vote}.`,
          now
        ),
        version: state.version + 1,
      };

      if (allEligibleVoted) {
        return resolveFinalVerdict(nextState, now);
      }

      return nextState;
    }

    case 'FORCE_EXPIRE_TIMER': {
      switch (state.phase) {
        case 'PREP': {
          const speaker = state.players[state.speakerIndex];
          const resolvedTake =
            state.currentTake.trim() || (state.mode === 'HARDCORE' ? state.prompt ?? '' : '');
          return {
            ...state,
            phase: 'CONTROVERSY_CHECK',
            currentTake: resolvedTake,
            initialVotes: {},
            coSignerId: null,
            phaseStartedAt: now,
            phaseEndsAt: now + CONTROVERSY_CHECK_DURATION_MS,
            eventLog: appendLog(
              state.eventLog,
              `PREP timer expired. ${speaker.name} pitches on mic — entering CONTROVERSY_CHECK.`,
              now
            ),
            version: state.version + 1,
          };
        }
        case 'CONTROVERSY_CHECK':
          return evaluateControversyCheck(
            {
              ...state,
              eventLog: appendLog(state.eventLog, 'CONTROVERSY_CHECK timer expired.', now),
            },
            now
          );
        case 'MONOLOGUE':
          return {
            ...state,
            phase: 'CROSS_EXAM',
            phaseStartedAt: now,
            phaseEndsAt: now + state.timers.crossExamMs,
            eventLog: appendLog(state.eventLog, 'MONOLOGUE timer expired. Entering CROSS_EXAM.', now),
            version: state.version + 1,
          };
        case 'CROSS_EXAM':
          return {
            ...state,
            phase: 'FINAL_VERDICT',
            phaseStartedAt: now,
            phaseEndsAt: now + FINAL_VERDICT_DURATION_MS,
            eventLog: appendLog(
              state.eventLog,
              'CROSS_EXAM timer expired. Entering FINAL_VERDICT.',
              now
            ),
            version: state.version + 1,
          };
        case 'FINAL_VERDICT':
          return resolveFinalVerdict(
            {
              ...state,
              eventLog: appendLog(state.eventLog, 'FINAL_VERDICT timer expired.', now),
            },
            now
          );
        default:
          return state;
      }
    }

    case 'SKIP_CURVEBALL_GRACE': {
      if (state.phase !== 'MONOLOGUE') return state;
      return {
        ...state,
        phaseStartedAt: now - CURVEBALL_GRACE_MS,
        eventLog: appendLog(
          state.eventLog,
          '[DEBUG] Skipped 15s Curveball grace period.',
          now
        ),
        version: state.version + 1,
      };
    }

    case 'END_GAME': {
      if (state.phase === 'LOBBY' || state.phase === 'GAME_OVER') return state;
      const actor = state.players.find((p) => p.id === action.playerId);
      if (!actor?.isHost) return state;

      return {
        ...state,
        phase: 'GAME_OVER',
        phaseStartedAt: null,
        phaseEndsAt: null,
        eventLog: appendLog(state.eventLog, `${actor.name} ended the game early.`, now),
        version: state.version + 1,
      };
    }

    case 'RESET_ROOM': {
      const resetPlayers = state.players.map((p) => ({
        ...p,
        score: 0,
        hasCurveball: true,
        curveballImmuneUntilTurn: null,
      }));

      return {
        ...createInitialRoomState(state.roomCode, now),
        players: resetPlayers,
        mode: state.mode,
        totalRounds: state.totalRounds,
        timers: state.timers,
        eventLog: appendLog(state.eventLog, 'Room reset to LOBBY.', now),
        version: state.version + 1,
      };
    }

    default:
      return state;
  }
}
