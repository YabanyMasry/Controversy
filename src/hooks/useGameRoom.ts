import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CROSS_EXAM_DURATION_MS,
  CURVEBALL_GRACE_MS,
  MONOLOGUE_DURATION_MS,
  PREP_DURATION_MS,
  createInitialRoomState,
  gameReducer,
} from '../engine/gameReducer';
import type { GameAction, RoomState } from '../types/game';

/**
 * Storage & realtime sync adapter interface.
 * Swap this implementation for Supabase Realtime, Firebase Firestore, etc.
 * without changing any React components.
 */
export interface RoomStorageAdapter {
  load(roomCode: string): RoomState | null;
  save(roomCode: string, state: RoomState): void;
  subscribe(roomCode: string, onUpdate: (state: RoomState) => void): () => void;
}

const STORAGE_KEY_PREFIX = 'controversy_room_';

function normalizeRoomState(parsed: RoomState, roomCode: string): RoomState {
  const base = createInitialRoomState(roomCode);
  return {
    ...base,
    ...parsed,
    timers: {
      prepMs: parsed.timers?.prepMs ?? PREP_DURATION_MS,
      monologueMs: parsed.timers?.monologueMs ?? MONOLOGUE_DURATION_MS,
      crossExamMs: parsed.timers?.crossExamMs ?? CROSS_EXAM_DURATION_MS,
    },
  };
}

export function createLocalBrowserRoomAdapter(): RoomStorageAdapter {
  return {
    load(roomCode: string): RoomState | null {
      try {
        const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${roomCode}`);
        if (!raw) return null;
        return normalizeRoomState(JSON.parse(raw) as RoomState, roomCode);
      } catch {
        return null;
      }
    },

    save(roomCode: string, state: RoomState): void {
      const key = `${STORAGE_KEY_PREFIX}${roomCode}`;
      try {
        window.localStorage.setItem(key, JSON.stringify(state));
      } catch {
        // Ignore storage quota errors in prototype
      }

      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(key);
        channel.postMessage(state);
        channel.close();
      }
    },

    subscribe(roomCode: string, onUpdate: (state: RoomState) => void): () => void {
      const key = `${STORAGE_KEY_PREFIX}${roomCode}`;
      let channel: BroadcastChannel | null = null;

      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(key);
        channel.onmessage = (event: MessageEvent<RoomState>) => {
          if (event.data && event.data.roomCode === roomCode) {
            onUpdate(normalizeRoomState(event.data, roomCode));
          }
        };
      }

      const handleStorage = (event: StorageEvent) => {
        if (event.key === key && event.newValue) {
          try {
            const parsed = JSON.parse(event.newValue) as RoomState;
            onUpdate(normalizeRoomState(parsed, roomCode));
          } catch {
            // Ignore malformed JSON
          }
        }
      };

      window.addEventListener('storage', handleStorage);

      return () => {
        if (channel) {
          channel.close();
        }
        window.removeEventListener('storage', handleStorage);
      };
    },
  };
}

export interface UseGameRoomResult {
  state: RoomState;
  dispatch: (action: GameAction) => void;
  remainingSeconds: number;
  curveballGraceRemainingSeconds: number;
}

export function useGameRoom(
  roomCode: string,
  customAdapter?: RoomStorageAdapter
): UseGameRoomResult {
  const adapter = useMemo(
    () => customAdapter ?? createLocalBrowserRoomAdapter(),
    [customAdapter]
  );

  const [state, setState] = useState<RoomState>(() => {
    const existing = adapter.load(roomCode);
    return existing ?? createInitialRoomState(roomCode);
  });

  const stateRef = useRef<RoomState>(state);
  stateRef.current = state;

  // Reload when roomCode changes
  useEffect(() => {
    const existing = adapter.load(roomCode);
    const next = existing ?? createInitialRoomState(roomCode);
    stateRef.current = next;
    setState(next);
  }, [roomCode, adapter]);

  // Subscribe to cross-tab / remote updates
  useEffect(() => {
    return adapter.subscribe(roomCode, (incoming) => {
      if (incoming.version > stateRef.current.version) {
        stateRef.current = incoming;
        setState(incoming);
      }
    });
  }, [roomCode, adapter]);

  const dispatch = useCallback(
    (action: GameAction) => {
      const prev = stateRef.current;
      const next = gameReducer(prev, action);
      if (next !== prev) {
        stateRef.current = next;
        setState(next);
        adapter.save(roomCode, next);
      }
    },
    [roomCode, adapter]
  );

  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Timestamp-based local countdown & automatic phase expiration
  useEffect(() => {
    const interval = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);

      const current = stateRef.current;
      if (current.phaseEndsAt !== null && now >= current.phaseEndsAt) {
        dispatch({ type: 'FORCE_EXPIRE_TIMER', now });
      }
    }, 200);

    return () => window.clearInterval(interval);
  }, [dispatch]);

  const remainingSeconds =
    state.phaseEndsAt !== null
      ? Math.max(0, Math.ceil((state.phaseEndsAt - nowMs) / 1000))
      : 0;

  const curveballGraceRemainingSeconds =
    state.phase === 'MONOLOGUE' && state.phaseStartedAt !== null
      ? Math.max(
          0,
          Math.ceil((state.phaseStartedAt + CURVEBALL_GRACE_MS - nowMs) / 1000)
        )
      : 0;

  return {
    state,
    dispatch,
    remainingSeconds,
    curveballGraceRemainingSeconds,
  };
}
