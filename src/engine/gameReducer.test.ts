import { describe, expect, it } from 'vitest';
import { CATEGORIES, CURVEBALL_PROMPTS, HARDCORE_TAKES } from '../data/prompts';
import {
  CURVEBALL_GRACE_MS,
  MAX_PLAYERS,
  createInitialRoomState,
  gameReducer,
} from './gameReducer';
import type { RoomState } from '../types/game';

function setupFourPlayerRoom(now = 1_000_000): RoomState {
  let state = createInitialRoomState('TEST', now);
  state = gameReducer(state, { type: 'JOIN_ROOM', playerId: 'p1', name: 'Alice', now });
  state = gameReducer(state, { type: 'JOIN_ROOM', playerId: 'p2', name: 'Bob', now });
  state = gameReducer(state, { type: 'JOIN_ROOM', playerId: 'p3', name: 'Charlie', now });
  state = gameReducer(state, { type: 'JOIN_ROOM', playerId: 'p4', name: 'Dana', now });
  return state;
}

describe('Controversy gameReducer', () => {
  it('contains required seed data counts', () => {
    expect(CATEGORIES.length).toBeGreaterThanOrEqual(10);
    expect(HARDCORE_TAKES.length).toBeGreaterThanOrEqual(15);
    expect(CURVEBALL_PROMPTS.length).toBeGreaterThanOrEqual(15);
  });

  it('requires minimum 3 players to start and initializes scores/curveballs', () => {
    let state = createInitialRoomState('R1', 1000);
    state = gameReducer(state, { type: 'JOIN_ROOM', playerId: 'p1', name: 'Alice', now: 1000 });
    state = gameReducer(state, { type: 'JOIN_ROOM', playerId: 'p2', name: 'Bob', now: 1000 });

    // Cannot start with 2 players
    state = gameReducer(state, { type: 'START_GAME', playerId: 'p1', now: 1000 });
    expect(state.phase).toBe('LOBBY');

    state = gameReducer(state, { type: 'JOIN_ROOM', playerId: 'p3', name: 'Charlie', now: 1000 });
    expect(state.players.every((p) => p.score === 0 && p.hasCurveball === true)).toBe(true);

    // Non-host cannot start
    state = gameReducer(state, { type: 'START_GAME', playerId: 'p2', now: 1000 });
    expect(state.phase).toBe('LOBBY');

    // Host starts
    state = gameReducer(state, { type: 'START_GAME', playerId: 'p1', now: 1000 });
    expect(state.phase).toBe('PREP');
    expect(state.speakerIndex).toBe(0);
  });

  it('enforces Mulligan rule on failed Controversy Check and skips on attempt 2', () => {
    let state = setupFourPlayerRoom(1000);
    state = gameReducer(state, { type: 'START_GAME', playerId: 'p1', now: 1000 });
    state = gameReducer(state, {
      type: 'SUBMIT_TAKE',
      playerId: 'p1',
      take: 'Water is wet',
      now: 2000,
    });
    expect(state.phase).toBe('CONTROVERSY_CHECK');

    // 2 AGREE, 1 DISAGREE -> fails majority (>50% DISAGREE)
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p2', vote: 'AGREE', now: 3000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p3', vote: 'AGREE', now: 3000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p4', vote: 'DISAGREE', now: 3000 });

    // Mulligan: reset to PREP with attempt = 2
    expect(state.phase).toBe('PREP');
    expect(state.attempt).toBe(2);
    expect(state.speakerIndex).toBe(0);

    // Attempt 2 fails again -> skip Alice, advance to Bob
    state = gameReducer(state, {
      type: 'SUBMIT_TAKE',
      playerId: 'p1',
      take: 'Ice is cold',
      now: 4000,
    });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p2', vote: 'AGREE', now: 5000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p3', vote: 'AGREE', now: 5000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p4', vote: 'AGREE', now: 5000 });

    expect(state.phase).toBe('PREP');
    expect(state.speakerIndex).toBe(1);
    expect(state.turnNumber).toBe(1);
    expect(state.attempt).toBe(1);
    expect(state.lastTurnSummary?.skipped).toBe(true);
  });

  it('locks Co-Signer when initialAgreeCount === 1, scores flips & co-signer bonus, and reloads curveballs', () => {
    let state = setupFourPlayerRoom(1000);
    state = gameReducer(state, { type: 'START_GAME', playerId: 'p1', now: 1000 });
    state = gameReducer(state, {
      type: 'SUBMIT_TAKE',
      playerId: 'p1',
      take: 'Cereal is soup',
      now: 2000,
    });

    // p2 AGREE (lone agree -> coSigner), p3 DISAGREE, p4 DISAGREE (2/3 > 50% -> pass)
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p2', vote: 'AGREE', now: 3000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p3', vote: 'DISAGREE', now: 3000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p4', vote: 'DISAGREE', now: 3000 });

    expect(state.phase).toBe('MONOLOGUE');
    expect(state.coSignerId).toBe('p2');

    // Curveball locked during 15s grace period
    state = gameReducer(state, {
      type: 'TRIGGER_CURVEBALL',
      playerId: 'p3',
      prompt: 'Speak only in questions!',
      now: 3000 + CURVEBALL_GRACE_MS - 1,
    });
    expect(state.curveballTriggeredBy).toBeNull();

    // Empty prompt rejected even after grace period
    state = gameReducer(state, {
      type: 'TRIGGER_CURVEBALL',
      playerId: 'p3',
      prompt: '   ',
      now: 3000 + CURVEBALL_GRACE_MS,
    });
    expect(state.curveballTriggeredBy).toBeNull();

    // Co-Signer / AGREE voter (p2) cannot throw a Curveball
    state = gameReducer(state, {
      type: 'TRIGGER_CURVEBALL',
      playerId: 'p2',
      prompt: 'Talk like a robot!',
      now: 3000 + CURVEBALL_GRACE_MS,
    });
    expect(state.curveballTriggeredBy).toBeNull();
    expect(state.players.find((p) => p.id === 'p2')?.hasCurveball).toBe(true);

    // Curveball succeeds after 15s grace period with player-typed prompt
    state = gameReducer(state, {
      type: 'TRIGGER_CURVEBALL',
      playerId: 'p3',
      prompt: 'Speak only in questions!',
      now: 3000 + CURVEBALL_GRACE_MS,
    });
    expect(state.curveballTriggeredBy).toBe('p3');
    expect(state.curveballPrompt).toBe('Speak only in questions!');
    expect(state.players.find((p) => p.id === 'p3')?.hasCurveball).toBe(false);

    // Single-shot lock: p4 cannot trigger another Curveball this speech
    state = gameReducer(state, {
      type: 'TRIGGER_CURVEBALL',
      playerId: 'p4',
      prompt: 'Whisper the rest!',
      now: 3000 + CURVEBALL_GRACE_MS + 1000,
    });
    expect(state.curveballTriggeredBy).toBe('p3');
    expect(state.players.find((p) => p.id === 'p4')?.hasCurveball).toBe(true);

    // End monologue early -> CROSS_EXAM -> FORCE_EXPIRE -> FINAL_VERDICT
    state = gameReducer(state, { type: 'END_MONOLOGUE_EARLY', playerId: 'p1', now: 20_000 });
    expect(state.phase).toBe('CROSS_EXAM');
    state = gameReducer(state, { type: 'FORCE_EXPIRE_TIMER', now: 50_000 });
    expect(state.phase).toBe('FINAL_VERDICT');

    // Co-signer p2 cannot vote in FINAL_VERDICT
    state = gameReducer(state, { type: 'CAST_FINAL_VOTE', playerId: 'p2', vote: 'AGREE', now: 51_000 });
    expect(state.finalVotes['p2']).toBeUndefined();

    // p3 flips to AGREE (reloads curveball!), p4 holds DISAGREE
    state = gameReducer(state, { type: 'CAST_FINAL_VOTE', playerId: 'p3', vote: 'AGREE', now: 52_000 });
    state = gameReducer(state, { type: 'CAST_FINAL_VOTE', playerId: 'p4', vote: 'DISAGREE', now: 53_000 });

    // Turn resolved -> Bob (index 1) is now in PREP
    expect(state.phase).toBe('PREP');
    expect(state.speakerIndex).toBe(1);
    expect(state.players.find((p) => p.id === 'p1')?.score).toBe(1); // 1 flip
    expect(state.players.find((p) => p.id === 'p2')?.score).toBe(1); // co-signer bonus
    expect(state.players.find((p) => p.id === 'p3')?.hasCurveball).toBe(true); // flipper reload!
    expect(state.players.find((p) => p.id === 'p1')?.curveballImmuneUntilTurn).toBe(4); // immune for 4 turns
  });

  it('reloads Speaker curveball on 0 flips and enforces speaker immunity until full rotation', () => {
    let state = setupFourPlayerRoom(1000);
    state = gameReducer(state, { type: 'SET_TOTAL_ROUNDS', playerId: 'p1', totalRounds: 2, now: 1000 });
    state = gameReducer(state, { type: 'START_GAME', playerId: 'p1', now: 1000 });

    // Consume Alice's curveball? First let Alice be curveballed on Turn 0, and get 0 flips
    state = gameReducer(state, { type: 'SUBMIT_TAKE', playerId: 'p1', take: 'Take 1', now: 2000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p2', vote: 'DISAGREE', now: 3000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p3', vote: 'DISAGREE', now: 3000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p4', vote: 'DISAGREE', now: 3000 });

    // Hit Alice with Curveball on Turn 0
    state = gameReducer(state, {
      type: 'TRIGGER_CURVEBALL',
      playerId: 'p2',
      prompt: 'Use a pirate accent!',
      now: 3000 + CURVEBALL_GRACE_MS,
    });
    expect(state.players.find((p) => p.id === 'p1')?.curveballImmuneUntilTurn).toBe(4);

    // Finish Turn 0 with 0 flips
    state = gameReducer(state, { type: 'END_MONOLOGUE_EARLY', playerId: 'p1', now: 20_000 });
    state = gameReducer(state, { type: 'FORCE_EXPIRE_TIMER', now: 50_000 });
    state = gameReducer(state, { type: 'CAST_FINAL_VOTE', playerId: 'p2', vote: 'DISAGREE', now: 51_000 });
    state = gameReducer(state, { type: 'CAST_FINAL_VOTE', playerId: 'p3', vote: 'DISAGREE', now: 51_000 });
    state = gameReducer(state, { type: 'CAST_FINAL_VOTE', playerId: 'p4', vote: 'DISAGREE', now: 51_000 });

    expect(state.lastTurnSummary?.flipsCount).toBe(0);
    expect(state.players.find((p) => p.id === 'p1')?.hasCurveball).toBe(true);
    expect(state.turnNumber).toBe(1);

    // Advance turns 1, 2, 3 (Bob, Charlie, Dana) back to Alice at turn 4
    for (let t = 1; t <= 3; t++) {
      const spk = state.players[state.speakerIndex].id;
      state = gameReducer(state, { type: 'SUBMIT_TAKE', playerId: spk, take: `Take ${t}`, now: 60_000 + t * 10_000 });
      for (const p of state.players) {
        if (p.id !== spk) {
          state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: p.id, vote: 'DISAGREE', now: 61_000 + t * 10_000 });
        }
      }
      state = gameReducer(state, { type: 'END_MONOLOGUE_EARLY', playerId: spk, now: 62_000 + t * 10_000 });
      state = gameReducer(state, { type: 'FORCE_EXPIRE_TIMER', now: 63_000 + t * 10_000 });
      state = gameReducer(state, { type: 'FORCE_EXPIRE_TIMER', now: 64_000 + t * 10_000 });
    }

    // Now at turnNumber === 4 (Alice again): full rotation passed, so p3 can Curveball Alice!
    expect(state.turnNumber).toBe(4);
    expect(state.speakerIndex).toBe(0);
    state = gameReducer(state, { type: 'SUBMIT_TAKE', playerId: 'p1', take: 'Take 4', now: 200_000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p2', vote: 'DISAGREE', now: 201_000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p3', vote: 'DISAGREE', now: 201_000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p4', vote: 'DISAGREE', now: 201_000 });

    state = gameReducer(state, {
      type: 'TRIGGER_CURVEBALL',
      playerId: 'p3',
      prompt: 'No hand gestures allowed!',
      now: 201_000 + CURVEBALL_GRACE_MS,
    });
    expect(state.curveballTriggeredBy).toBe('p3');
    expect(state.curveballPrompt).toBe('No hand gestures allowed!');
  });

  it('allows voice-first FREEFORM and CATEGORY PREP without typing a take', () => {
    let state = setupFourPlayerRoom(1000);
    state = gameReducer(state, { type: 'SELECT_MODE', playerId: 'p1', mode: 'CATEGORY', now: 1000 });
    state = gameReducer(state, { type: 'START_GAME', playerId: 'p1', now: 1000 });
    expect(state.phase).toBe('PREP');
    expect(state.prompt).toBeTruthy();

    // Speaker clicks ready with no typed take string
    state = gameReducer(state, { type: 'SUBMIT_TAKE', playerId: 'p1', now: 2000 });
    expect(state.phase).toBe('CONTROVERSY_CHECK');
    expect(state.currentTake).toBe('');
  });

  it('applies host-configured Prep, Monologue, and Cross-Exam timers', () => {
    let state = setupFourPlayerRoom(1000);
    state = gameReducer(state, {
      type: 'SET_TIMERS',
      playerId: 'p1',
      timers: { prepMs: 15_000, monologueMs: 90_000, crossExamMs: 45_000 },
      now: 1000,
    });
    state = gameReducer(state, { type: 'START_GAME', playerId: 'p1', now: 2000 });
    expect(state.phaseEndsAt).toBe(2000 + 15_000);

    state = gameReducer(state, { type: 'SUBMIT_TAKE', playerId: 'p1', now: 3000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p2', vote: 'DISAGREE', now: 4000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p3', vote: 'DISAGREE', now: 4000 });
    state = gameReducer(state, { type: 'CAST_INITIAL_VOTE', playerId: 'p4', vote: 'DISAGREE', now: 4000 });
    expect(state.phase).toBe('MONOLOGUE');
    expect(state.phaseEndsAt).toBe(4000 + 90_000);

    state = gameReducer(state, { type: 'END_MONOLOGUE_EARLY', playerId: 'p1', now: 25_000 });
    expect(state.phase).toBe('CROSS_EXAM');
    expect(state.phaseEndsAt).toBe(25_000 + 45_000);
  });

  it('enforces MAX_PLAYERS cap and handles REMOVE_PLAYER (self-leave, host kick, host promotion)', () => {
    let state = createInitialRoomState('ROOM', 1000);
    for (let i = 1; i <= MAX_PLAYERS + 2; i++) {
      state = gameReducer(state, {
        type: 'JOIN_ROOM',
        playerId: `p${i}`,
        name: `Player ${i}`,
        now: 1000,
      });
    }
    expect(state.players.length).toBe(MAX_PLAYERS);

    // Non-host cannot kick another player
    state = gameReducer(state, {
      type: 'REMOVE_PLAYER',
      playerId: 'p2',
      targetPlayerId: 'p3',
      now: 1100,
    });
    expect(state.players.some((p) => p.id === 'p3')).toBe(true);

    // Host can kick a player in LOBBY
    state = gameReducer(state, {
      type: 'REMOVE_PLAYER',
      playerId: 'p1',
      targetPlayerId: 'p10',
      now: 1200,
    });
    expect(state.players.some((p) => p.id === 'p10')).toBe(false);
    expect(state.players.length).toBe(MAX_PLAYERS - 1);

    // Player can leave on their own
    state = gameReducer(state, {
      type: 'REMOVE_PLAYER',
      playerId: 'p9',
      targetPlayerId: 'p9',
      now: 1300,
    });
    expect(state.players.some((p) => p.id === 'p9')).toBe(false);

    // Host leaving promotes next player to Host
    state = gameReducer(state, {
      type: 'REMOVE_PLAYER',
      playerId: 'p1',
      targetPlayerId: 'p1',
      now: 1400,
    });
    expect(state.players[0].id).toBe('p2');
    expect(state.players[0].isHost).toBe(true);
  });
});
