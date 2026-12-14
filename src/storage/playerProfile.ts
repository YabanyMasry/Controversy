/**
 * Local player profile persistence (name history, personal best score, games played, wins).
 * Powers meaningful HUD metadata across screens and speeds up joining/creating rooms.
 */

const PROFILE_STORAGE_KEY = 'controversy_player_profile_v1';
const MAX_RECENT_NAMES = 4;

export interface PlayerProfile {
  displayName: string;
  recentNames: string[];
  bestScore: number;
  gamesPlayed: number;
  wins: number;
  lastRoomCode: string;
}

const DEFAULT_PROFILE: PlayerProfile = {
  displayName: '',
  recentNames: [],
  bestScore: 0,
  gamesPlayed: 0,
  wins: 0,
  lastRoomCode: '',
};

export function sanitizeDisplayName(raw: string): string {
  return raw.trim().toUpperCase().slice(0, 14);
}

export function loadPlayerProfile(): PlayerProfile {
  if (typeof window === 'undefined') return { ...DEFAULT_PROFILE };
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROFILE };
    const parsed = JSON.parse(raw) as Partial<PlayerProfile>;
    const displayName =
      typeof parsed.displayName === 'string'
        ? sanitizeDisplayName(parsed.displayName)
        : '';
    const recentNames = Array.isArray(parsed.recentNames)
      ? parsed.recentNames
          .filter((n): n is string => typeof n === 'string')
          .map(sanitizeDisplayName)
          .filter(Boolean)
          .slice(0, MAX_RECENT_NAMES)
      : [];
    return {
      displayName,
      recentNames,
      bestScore:
        typeof parsed.bestScore === 'number' && parsed.bestScore >= 0
          ? Math.floor(parsed.bestScore)
          : 0,
      gamesPlayed:
        typeof parsed.gamesPlayed === 'number' && parsed.gamesPlayed >= 0
          ? Math.floor(parsed.gamesPlayed)
          : 0,
      wins:
        typeof parsed.wins === 'number' && parsed.wins >= 0
          ? Math.floor(parsed.wins)
          : 0,
      lastRoomCode:
        typeof parsed.lastRoomCode === 'string'
          ? parsed.lastRoomCode.trim().toUpperCase().slice(0, 10)
          : '',
    };
  } catch {
    return { ...DEFAULT_PROFILE };
  }
}

function persistProfile(profile: PlayerProfile): PlayerProfile {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  return profile;
}

export function savePlayerIdentity(
  name: string,
  roomCode?: string
): PlayerProfile {
  const current = loadPlayerProfile();
  const cleanName = sanitizeDisplayName(name);
  const cleanRoom = roomCode ? roomCode.trim().toUpperCase().slice(0, 10) : current.lastRoomCode;

  if (!cleanName) {
    return persistProfile({ ...current, lastRoomCode: cleanRoom });
  }

  const deduped = [
    cleanName,
    ...current.recentNames.filter((n) => n !== cleanName),
  ].slice(0, MAX_RECENT_NAMES);

  return persistProfile({
    ...current,
    displayName: cleanName,
    recentNames: deduped,
    lastRoomCode: cleanRoom,
  });
}

export function recordMatchOutcome(opts: {
  displayName?: string;
  score: number;
  won: boolean;
}): { profile: PlayerProfile; isNewBest: boolean } {
  const current = loadPlayerProfile();
  const safeScore = Math.max(0, Math.floor(opts.score));
  const isNewBest = safeScore > current.bestScore && safeScore > 0;
  const cleanName = opts.displayName
    ? sanitizeDisplayName(opts.displayName)
    : current.displayName;

  const recentNames = cleanName
    ? [cleanName, ...current.recentNames.filter((n) => n !== cleanName)].slice(
        0,
        MAX_RECENT_NAMES
      )
    : current.recentNames;

  const updated = persistProfile({
    ...current,
    displayName: cleanName || current.displayName,
    recentNames,
    bestScore: Math.max(current.bestScore, safeScore),
    gamesPlayed: current.gamesPlayed + 1,
    wins: current.wins + (opts.won ? 1 : 0),
  });

  return { profile: updated, isNewBest };
}

export function formatHiScore(score: number): string {
  return `HI-${String(Math.max(0, Math.floor(score))).padStart(2, '0')} PTS`;
}
