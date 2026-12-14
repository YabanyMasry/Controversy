import type { GameAction, RoomState } from '../types/game';
import { createPeerSession } from './peerTransport';
import { createSupabaseSession, isSupabaseConfigured } from './supabaseTransport';

export type TransportMode = 'supabase' | 'peerjs';
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error';

export type WireMessage =
  | { kind: 'ACTION'; action: GameAction }
  | { kind: 'SYNC_REQUEST'; playerId: string; playerName: string }
  | { kind: 'STATE'; state: RoomState; hostNow: number }
  | { kind: 'ERROR'; message: string };

export interface MultiplayerSession {
  mode: TransportMode;
  role: 'host' | 'guest';
  roomCode: string;
  /** Host broadcasts authoritative state to all guests */
  broadcastState: (state: RoomState) => void;
  /** Guest sends an action to the authoritative Host */
  sendAction: (action: GameAction) => void;
  /** Cleanly close all sockets / peer connections */
  destroy: () => void;
}

export interface CreateSessionOptions {
  role: 'host' | 'guest';
  roomCode: string;
  playerId: string;
  playerName: string;
  /** Host provides a getter for the latest authoritative RoomState */
  getAuthoritativeState?: () => RoomState;
  /** Host callback when a guest sends an action */
  onGuestAction?: (action: GameAction) => void;
  /** Guest callback when authoritative state arrives from Host */
  onStateReceived?: (state: RoomState, hostNow: number) => void;
  /** Connection lifecycle callbacks */
  onStatusChange?: (status: ConnectionStatus, detail?: string) => void;
  onError?: (message: string) => void;
}

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_PLAYER_ID_KEY = 'controversy_session_player_id_v1';

export function generateRoomCode(length = 4): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

export function normalizeRoomCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
}

/**
 * Generates a unique player ID per browser tab (stored in sessionStorage) so:
 * - Refreshing your tab preserves your exact player seat,
 * - Opening two tabs on the same computer gives two distinct players for easy testing!
 */
export function getOrCreateSessionPlayerId(): string {
  if (typeof window === 'undefined') {
    return `p_${Math.random().toString(36).slice(2, 10)}`;
  }
  try {
    const existing = window.sessionStorage.getItem(SESSION_PLAYER_ID_KEY);
    if (existing) return existing;
    const created = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    window.sessionStorage.setItem(SESSION_PLAYER_ID_KEY, created);
    return created;
  } catch {
    return `p_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function getActiveTransportMode(): TransportMode {
  return isSupabaseConfigured() ? 'supabase' : 'peerjs';
}

export function createMultiplayerSession(opts: CreateSessionOptions): MultiplayerSession {
  if (isSupabaseConfigured()) {
    return createSupabaseSession(opts);
  }
  return createPeerSession(opts);
}

/** Parses `#join=CODE` or `?room=CODE` from the browser URL for 1-click Discord invite links */
export function readInviteRoomCodeFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const hashMatch = window.location.hash.match(/join=([a-zA-Z0-9]{3,8})/i);
  if (hashMatch?.[1]) {
    return normalizeRoomCode(hashMatch[1]);
  }
  const searchParams = new URLSearchParams(window.location.search);
  const queryCode = searchParams.get('room') ?? searchParams.get('join');
  if (queryCode) {
    const clean = normalizeRoomCode(queryCode);
    return clean.length >= 3 ? clean : null;
  }
  return null;
}

export function buildInviteUrl(roomCode: string): string {
  if (typeof window === 'undefined') return `#join=${roomCode}`;
  const base = `${window.location.origin}${window.location.pathname}`;
  return `${base}#join=${normalizeRoomCode(roomCode)}`;
}
