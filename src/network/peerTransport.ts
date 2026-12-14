import Peer, { type DataConnection } from 'peerjs';
import type { GameAction, RoomState } from '../types/game';
import type {
  CreateSessionOptions,
  MultiplayerSession,
  WireMessage,
} from './multiplayerTransport';

const PEER_ID_PREFIX = 'controversy-v2-room-';

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export function createPeerSession(opts: CreateSessionOptions): MultiplayerSession {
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

  const hostPeerId = `${PEER_ID_PREFIX}${roomCode}`;
  let destroyed = false;
  let hostConn: DataConnection | null = null;
  const guestConns = new Map<string, DataConnection>();
  const guestPeerToPlayerId = new Map<string, string>();
  let connectTimeoutId: number | null = null;

  onStatusChange?.('connecting', role === 'host' ? 'OPENING P2P ROOM...' : `JOINING ${roomCode}...`);

  const peer =
    role === 'host'
      ? new Peer(hostPeerId, {
          debug: 0,
          config: { iceServers: ICE_SERVERS },
        })
      : new Peer({
          debug: 0,
          config: { iceServers: ICE_SERVERS },
        });

  const clearTimer = () => {
    if (connectTimeoutId !== null) {
      window.clearTimeout(connectTimeoutId);
      connectTimeoutId = null;
    }
  };

  const safeSend = (conn: DataConnection, msg: WireMessage) => {
    if (!conn.open) return;
    try {
      conn.send(msg);
    } catch {
      // Ignore send failure on closing channel
    }
  };

  if (role === 'host') {
    connectTimeoutId = window.setTimeout(() => {
      if (!destroyed && !peer.open) {
        onStatusChange?.('error', 'SIGNALING SERVER TIMEOUT');
        onError?.('Could not reach signaling server. Check your internet or retry.');
      }
    }, 10_000);

    peer.on('open', () => {
      if (destroyed) return;
      clearTimer();
      onStatusChange?.('connected', 'ONLINE • P2P HOST');
    });

    peer.on('connection', (conn) => {
      if (destroyed) {
        conn.close();
        return;
      }

      conn.on('open', () => {
        if (destroyed) {
          conn.close();
          return;
        }
        guestConns.set(conn.peer, conn);
      });

      conn.on('data', (raw) => {
        if (destroyed || !raw || typeof raw !== 'object') return;
        const msg = raw as WireMessage;
        if (msg.kind === 'ACTION') {
          if (msg.action.type === 'JOIN_ROOM') {
            guestPeerToPlayerId.set(conn.peer, msg.action.playerId);
          }
          onGuestAction?.(msg.action);
        } else if (msg.kind === 'SYNC_REQUEST') {
          const latest = getAuthoritativeState?.();
          if (latest) {
            safeSend(conn, { kind: 'STATE', state: latest, hostNow: Date.now() });
          }
        }
      });

      const cleanupGuest = () => {
        guestConns.delete(conn.peer);
        const leftPlayerId = guestPeerToPlayerId.get(conn.peer);
        guestPeerToPlayerId.delete(conn.peer);
        if (!destroyed && leftPlayerId) {
          const latest = getAuthoritativeState?.();
          if (latest && latest.phase === 'LOBBY') {
            onGuestAction?.({
              type: 'REMOVE_PLAYER',
              playerId: leftPlayerId,
              targetPlayerId: leftPlayerId,
            });
          }
        }
      };
      conn.on('close', cleanupGuest);
      conn.on('error', cleanupGuest);
    });

    peer.on('error', (err) => {
      if (destroyed) return;
      clearTimer();
      const errType = (err as { type?: string }).type ?? '';
      if (errType === 'unavailable-id') {
        onStatusChange?.('error', 'ROOM CODE IN USE');
        onError?.(`Room code ${roomCode} is already in use. Try another code!`);
      } else {
        onStatusChange?.('error', 'CONNECTION ERROR');
        onError?.(err.message || 'Could not host online room.');
      }
    });
  } else {
    // Guest flow
    let receivedState = false;
    connectTimeoutId = window.setTimeout(() => {
      if (!destroyed && !receivedState) {
        onStatusChange?.('error', 'ROOM NOT FOUND');
        onError?.(`Could not find room "${roomCode}". Double-check the code or ask the host.`);
      }
    }, 10_000);

    peer.on('open', () => {
      if (destroyed) return;
      const conn = peer.connect(hostPeerId, { reliable: true });
      hostConn = conn;

      conn.on('open', () => {
        if (destroyed) {
          conn.close();
          return;
        }
        // Immediately register this player with Host & request full authoritative state
        safeSend(conn, {
          kind: 'ACTION',
          action: { type: 'JOIN_ROOM', playerId, name: playerName },
        });
        safeSend(conn, {
          kind: 'SYNC_REQUEST',
          playerId,
          playerName,
        });
      });

      conn.on('data', (raw) => {
        if (destroyed || !raw || typeof raw !== 'object') return;
        const msg = raw as WireMessage;
        if (msg.kind === 'STATE') {
          if (!receivedState) {
            receivedState = true;
            clearTimer();
            onStatusChange?.('connected', 'ONLINE • P2P');
          }
          onStateReceived?.(msg.state, msg.hostNow);
        } else if (msg.kind === 'ERROR') {
          clearTimer();
          onStatusChange?.('error', msg.message);
          onError?.(msg.message);
        }
      });

      conn.on('close', () => {
        if (destroyed) return;
        clearTimer();
        onStatusChange?.('error', 'HOST DISCONNECTED');
        onError?.('The host closed the room or disconnected.');
      });

      conn.on('error', () => {
        if (destroyed) return;
        clearTimer();
        onStatusChange?.('error', 'CONNECTION LOST');
        onError?.('Lost connection to the host.');
      });
    });

    peer.on('error', (err) => {
      if (destroyed) return;
      clearTimer();
      const errType = (err as { type?: string }).type ?? '';
      if (errType === 'peer-unavailable') {
        onStatusChange?.('error', 'ROOM NOT FOUND');
        onError?.(`Room "${roomCode}" was not found. Make sure the host created it first!`);
      } else {
        onStatusChange?.('error', 'CONNECTION ERROR');
        onError?.(err.message || 'Could not connect to room.');
      }
    });
  }

  return {
    mode: 'peerjs',
    role,
    roomCode,
    broadcastState(state: RoomState) {
      if (destroyed || role !== 'host') return;
      const payload: WireMessage = { kind: 'STATE', state, hostNow: Date.now() };
      for (const conn of guestConns.values()) {
        safeSend(conn, payload);
      }
    },
    sendAction(action: GameAction) {
      if (destroyed || role !== 'guest' || !hostConn?.open) return;
      safeSend(hostConn, { kind: 'ACTION', action });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimer();
      hostConn?.close();
      hostConn = null;
      for (const conn of guestConns.values()) {
        conn.close();
      }
      guestConns.clear();
      peer.destroy();
    },
  };
}
