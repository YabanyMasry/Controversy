import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import type { GameAction, RoomState } from '../types/game';
import type { CreateSessionOptions, MultiplayerSession } from './multiplayerTransport';

let cachedSupabase: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  return Boolean(typeof url === 'string' && url.trim() && typeof key === 'string' && key.trim());
}

function getSupabaseClient(): SupabaseClient {
  if (!cachedSupabase) {
    cachedSupabase = createClient(
      String(import.meta.env.VITE_SUPABASE_URL).trim(),
      String(import.meta.env.VITE_SUPABASE_ANON_KEY).trim(),
      {
        realtime: {
          params: { eventsPerSecond: 20 },
        },
      }
    );
  }
  return cachedSupabase;
}

/**
 * Zero-table Cloud WebSocket multiplayer via Supabase Realtime Broadcast + Presence.
 * Activates automatically whenever VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY are set.
 */
export function createSupabaseSession(opts: CreateSessionOptions): MultiplayerSession {
  const {
    role,
    roomCode,
    playerId,
    playerName,
    getAuthoritativeState,
    onGuestAction,
    onStateReceived,
    onStatusChange,
    onError,
  } = opts;

  const client = getSupabaseClient();
  let destroyed = false;
  let receivedState = false;
  let hostSeen = false;
  let joinTimeoutId: number | null = null;

  onStatusChange?.(
    'connecting',
    role === 'host' ? 'OPENING CLOUD ROOM...' : `JOINING ${roomCode}...`
  );

  const channel: RealtimeChannel = client.channel(`controversy-room-${roomCode}`, {
    config: {
      broadcast: { self: false },
      presence: { key: playerId },
    },
  });

  const clearTimer = () => {
    if (joinTimeoutId !== null) {
      window.clearTimeout(joinTimeoutId);
      joinTimeoutId = null;
    }
  };

  const sendStateBroadcast = (state: RoomState) => {
    if (destroyed) return;
    channel
      .send({
        type: 'broadcast',
        event: 'room_state',
        payload: { state, hostNow: Date.now() },
      })
      .catch(() => {});
  };

  if (role === 'host') {
    channel
      .on('broadcast', { event: 'guest_action' }, ({ payload }) => {
        if (destroyed || !payload?.action) return;
        onGuestAction?.(payload.action as GameAction);
      })
      .on('broadcast', { event: 'sync_request' }, () => {
        if (destroyed) return;
        const latest = getAuthoritativeState?.();
        if (latest) {
          sendStateBroadcast(latest);
        }
      })
      .subscribe(async (status) => {
        if (destroyed) return;
        if (status === 'SUBSCRIBED') {
          await channel.track({ role: 'host', playerId, playerName });
          onStatusChange?.('connected', 'ONLINE • CLOUD HOST');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          onStatusChange?.('error', 'CLOUD CONNECTION ERROR');
          onError?.('Could not connect to Supabase Realtime.');
        }
      });
  } else {
    const requestJoin = () => {
      if (destroyed) return;
      channel
        .send({
          type: 'broadcast',
          event: 'guest_action',
          payload: {
            action: { type: 'JOIN_ROOM', playerId, name: playerName } as GameAction,
          },
        })
        .catch(() => {});
      channel
        .send({
          type: 'broadcast',
          event: 'sync_request',
          payload: { playerId, playerName },
        })
        .catch(() => {});
    };

    joinTimeoutId = window.setTimeout(() => {
      if (!destroyed && !receivedState) {
        onStatusChange?.('error', 'ROOM NOT FOUND');
        onError?.(`Room "${roomCode}" not found. Ask the host to verify the room code.`);
      }
    }, 6500);

    channel
      .on('broadcast', { event: 'room_state' }, ({ payload }) => {
        if (destroyed || !payload?.state) return;
        if (!receivedState) {
          receivedState = true;
          clearTimer();
          onStatusChange?.('connected', 'ONLINE • CLOUD');
        }
        onStateReceived?.(payload.state as RoomState, Number(payload.hostNow) || Date.now());
      })
      .on('presence', { event: 'sync' }, () => {
        if (destroyed) return;
        const presences = channel.presenceState<{ role?: string }>();
        const hasHost = Object.values(presences).some((list) =>
          list.some((item) => item.role === 'host')
        );
        if (hasHost && !hostSeen) {
          hostSeen = true;
          requestJoin();
        } else if (!hasHost && hostSeen && receivedState) {
          onStatusChange?.('error', 'HOST DISCONNECTED');
          onError?.('The host closed the room or disconnected.');
        }
      })
      .subscribe(async (status) => {
        if (destroyed) return;
        if (status === 'SUBSCRIBED') {
          await channel.track({ role: 'guest', playerId, playerName });
          requestJoin();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          clearTimer();
          onStatusChange?.('error', 'CLOUD CONNECTION ERROR');
          onError?.('Could not connect to Supabase Realtime.');
        }
      });
  }

  return {
    mode: 'supabase',
    role,
    roomCode,
    broadcastState(state: RoomState) {
      if (destroyed || role !== 'host') return;
      sendStateBroadcast(state);
    },
    sendAction(action: GameAction) {
      if (destroyed || role !== 'guest') return;
      channel
        .send({
          type: 'broadcast',
          event: 'guest_action',
          payload: { action },
        })
        .catch(() => {});
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimer();
      client.removeChannel(channel).catch(() => {});
    },
  };
}
