import { useCallback, useEffect, useRef, useState } from 'react';
import { nesMusic } from '../audio/nesMusic';
import { nesSfx } from '../audio/nesSfx';
import { CrtDomWrapper } from '../components/crt/CrtDomWrapper';
import {
  CrtIntroCanvas,
  playIntroCollapseZip,
  playIntroPowerClick,
  playIntroStartLock,
  unlockIntroAudio,
} from '../components/crt/CrtIntroCanvas';
import {
  CRT_PRESETS,
  lerpCrtSettings,
  type CrtSettings,
} from '../components/crt/crtShader';
import { NesSettingsMenu } from '../components/nes/NesSettingsMenu';
import { CURVEBALL_PROMPTS, HARDCORE_TAKES } from '../data/prompts';
import {
  CURVEBALL_GRACE_MS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  createInitialRoomState,
  gameReducer,
  isSpeakerCurveballImmune,
} from '../engine/gameReducer';
import {
  buildInviteUrl,
  createMultiplayerSession,
  generateRoomCode,
  getActiveTransportMode,
  getOrCreateSessionPlayerId,
  normalizeRoomCode,
  readInviteRoomCodeFromUrl,
  type ConnectionStatus,
  type MultiplayerSession,
} from '../network/multiplayerTransport';
import {
  formatHiScore,
  loadPlayerProfile,
  recordMatchOutcome,
  savePlayerIdentity,
  type PlayerProfile,
} from '../storage/playerProfile';
import type { GameAction, GameMode, RoomState } from '../types/game';
import '../nesUi.css';

const NES_ARCADE_CRT = CRT_PRESETS.find((p) => p.id === 'nes-arcade')!.settings;
const VHS_INTRO_CRT = CRT_PRESETS.find((p) => p.id === 'vhs')!.settings;
const BOOT_LOGO_CRT = NES_ARCADE_CRT;

function easeInOutCubic(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

interface BootTransitionFrame {
  introOpacity: number;
  introScaleX: number;
  introScaleY: number;
  gameClipInsetPct: number;
  gameScaleY: number;
  centerBeamOpacity: number;
  centerBeamScaleY: number;
  edgeBeamOffsetVh: number;
  edgeBeamOpacity: number;
  reigniteFlashOpacity: number;
  domOptOpacity: number;
}

const IDLE_INTRO_FRAME: BootTransitionFrame = {
  introOpacity: 1,
  introScaleX: 1,
  introScaleY: 1,
  gameClipInsetPct: 50,
  gameScaleY: 1,
  centerBeamOpacity: 0,
  centerBeamScaleY: 1,
  edgeBeamOffsetVh: 0,
  edgeBeamOpacity: 0,
  reigniteFlashOpacity: 0,
  domOptOpacity: 0,
};

const DONE_INTRO_FRAME: BootTransitionFrame = {
  introOpacity: 0,
  introScaleX: 1,
  introScaleY: 1,
  gameClipInsetPct: 0,
  gameScaleY: 1,
  centerBeamOpacity: 0,
  centerBeamScaleY: 1,
  edgeBeamOffsetVh: 50,
  edgeBeamOpacity: 0,
  reigniteFlashOpacity: 0,
  domOptOpacity: 1,
};

const BOT_PROFILES = [
  { id: 'bot_maya', name: 'MAYA' },
  { id: 'bot_devon', name: 'DEVON' },
  { id: 'bot_sam', name: 'SAM' },
  { id: 'bot_jordan', name: 'JORDAN' },
  { id: 'bot_kai', name: 'KAI' },
];

const BOT_VOICE_QUIPS = [
  '“I stand by this 100% — you all know I am right!”',
  '“Hear me out for 10 seconds before you boo me...”',
  '“Wait, wait — think about it logically!”',
  '“Okay fine, maybe it is a little chaotic, BUT STILL!”',
  '“Nobody wants to admit it, so I am saying it on mic.”',
];

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function SimulatedDemoPage() {
  // Persistent local player profile (real personal best score, saved names, wins & games played)
  const [profile, setProfile] = useState<PlayerProfile>(() => loadPlayerProfile());
  const [isNewPersonalBest, setIsNewPersonalBest] = useState(false);
  const recordedGameOverRef = useRef(false);

  // Check if the player arrived via a shared Discord invite link (#join=CODE)
  const initialInviteCodeRef = useRef<string | null>(readInviteRoomCodeFromUrl());

  // Pre-room navigation: 'start' -> 'join' | 'settings' -> 'room' (driven by real gameReducer)
  const [view, setView] = useState<'start' | 'join' | 'settings' | 'room'>(() =>
    initialInviteCodeRef.current ? 'join' : 'start'
  );
  const prevViewRef = useRef<'start' | 'join' | 'room'>('start');
  const [startMenuIdx, setStartMenuIdx] = useState(0);
  const [joinAction, setJoinAction] = useState<'join' | 'create'>(() =>
    initialInviteCodeRef.current ? 'join' : 'create'
  );
  const [roomCodeInput, setRoomCodeInput] = useState(
    () => initialInviteCodeRef.current || generateRoomCode()
  );
  const [playerNameInput, setPlayerNameInput] = useState(
    () => loadPlayerProfile().displayName || ''
  );
  const [localPlayerId] = useState<string>(() => getOrCreateSessionPlayerId());

  // Online Multiplayer Session state (PeerJS WebRTC zero-setup or Supabase Realtime Cloud)
  const [sessionRole, setSessionRole] = useState<'host' | 'guest'>('host');
  const sessionRoleRef = useRef<'host' | 'guest'>('host');
  sessionRoleRef.current = sessionRole;
  const sessionRef = useRef<MultiplayerSession | null>(null);
  const hasJoinedRoomRef = useRef<boolean>(false);
  const clockOffsetMsRef = useRef<number>(0);
  const [connStatus, setConnStatus] = useState<ConnectionStatus>('idle');
  const [connDetail, setConnDetail] = useState<string>('');
  const [connError, setConnError] = useState<string | null>(null);
  const [transportLabel] = useState<'CLOUD' | 'P2P'>(() =>
    getActiveTransportMode() === 'supabase' ? 'CLOUD' : 'P2P'
  );

  // Authoritative RoomState (Host mutates via gameReducer & broadcasts; Guests receive from Host)
  const [state, setState] = useState<RoomState>(() =>
    createInitialRoomState(initialInviteCodeRef.current || 'CONT')
  );
  const stateRef = useRef<RoomState>(state);
  stateRef.current = state;

  const applyAuthoritativeAction = useCallback((action: GameAction) => {
    setState((prev) => {
      const next = gameReducer(prev, { ...action, now: action.now ?? Date.now() });
      stateRef.current = next;
      if (next !== prev) {
        sessionRef.current?.broadcastState(next);
      }
      return next;
    });
  }, []);

  const dispatch = useCallback(
    (action: GameAction) => {
      if (sessionRoleRef.current === 'host') {
        applyAuthoritativeAction(action);
      } else {
        sessionRef.current?.sendAction(action);
      }
    },
    [applyAuthoritativeAction]
  );

  // Local timestamp countdown (synced to Host clock for Guests!)
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [curveballDraft, setCurveballDraft] = useState('');
  const [botSpokenTake, setBotSpokenTake] = useState('');
  const [botQuipIdx, setBotQuipIdx] = useState(0);

  // Fullscreen Powered-Off CRT -> TV Intro -> Boot Logo -> CRT Electron-Beam Collapse & Snap-Open into Start Screen
  const [introPhase, setIntroPhase] = useState<'standby' | 'playing' | 'morphing' | 'done'>(
    'standby'
  );
  const [morphFrame, setMorphFrame] = useState<BootTransitionFrame>(IDLE_INTRO_FRAME);
  const introPhaseRef = useRef(introPhase);
  introPhaseRef.current = introPhase;

  // Audio & CRT state
  const [sfxEnabled, setSfxEnabled] = useState<boolean>(() => nesSfx.isEnabled());
  const sfxEnabledRef = useRef(sfxEnabled);
  sfxEnabledRef.current = sfxEnabled;
  const [crtGlassOn, setCrtGlassOn] = useState(true);
  const [crtSettings, setCrtSettings] = useState<CrtSettings>(NES_ARCADE_CRT);
  const crtSettingsRef = useRef<CrtSettings>(crtSettings);
  crtSettingsRef.current = crtSettings;
  // Shared live CRT settings driving BOTH the embedded Intro AND the live Game through one single tube
  const [bootWarpCrt, setBootWarpCrt] = useState<CrtSettings | null>(NES_ARCADE_CRT);
  const activeCrtRef = useRef<CrtSettings>(NES_ARCADE_CRT);
  const bootWarpRafRef = useRef<number | null>(null);
  const [enableSvgBarrel, setEnableSvgBarrel] = useState(true);

  const cancelBootWarp = useCallback(() => {
    if (bootWarpRafRef.current !== null) {
      window.cancelAnimationFrame(bootWarpRafRef.current);
      bootWarpRafRef.current = null;
    }
    setBootWarpCrt(null);
  }, []);

  const handleManualCrtChange = useCallback(
    (next: CrtSettings) => {
      cancelBootWarp();
      setCrtSettings(next);
    },
    [cancelBootWarp]
  );

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageScale, setStageScale] = useState(1);

  // Proportionally scale the native 960x540 (16:9) NES canvas to fit inside the curved CRT safe-zone
  useEffect(() => {
    const computeScale = () => {
      const stage = stageRef.current;
      if (!stage) return;
      const safeFactor = crtGlassOn && enableSvgBarrel ? 0.89 : 0.98;
      const availW = Math.max(240, window.innerWidth * safeFactor);
      const availH = Math.max(240, window.innerHeight * safeFactor);
      const natW = stage.offsetWidth || 960;
      const natH = stage.offsetHeight || 540;
      const next = Math.min(availW / natW, availH / natH);
      setStageScale(Math.max(0.35, Math.min(3.5, next)));
    };

    computeScale();
    const ro = new ResizeObserver(computeScale);
    if (stageRef.current) ro.observe(stageRef.current);
    window.addEventListener('resize', computeScale);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', computeScale);
    };
  }, [
    view,
    state.phase,
    state.curveballPrompt,
    state.attempt,
    state.players.length,
    crtGlassOn,
    enableSvgBarrel,
  ]);

  const [transitionKey, setTransitionKey] = useState(0);
  const [alarmFlashKey, setAlarmFlashKey] = useState(0);
  const [isShaking, setIsShaking] = useState(false);
  const [toastText, setToastText] = useState('');
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimerRef = useRef<number | null>(null);
  const shakeTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastText(msg);
    setToastVisible(true);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastVisible(false), 1800);
  }, []);

  const triggerShakeAndAlarm = useCallback(() => {
    setAlarmFlashKey((k) => k + 1);
    setIsShaking(true);
    nesSfx.curveballAlarm();
    if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
    shakeTimerRef.current = window.setTimeout(() => setIsShaking(false), 280);
  }, []);

  useEffect(() => {
    return () => {
      nesMusic.stop();
      sessionRef.current?.destroy();
      sessionRef.current = null;
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
      if (bootWarpRafRef.current !== null) window.cancelAnimationFrame(bootWarpRafRef.current);
    };
  }, []);

  // Start chiptune lobby music once the intro hands off to the live Start Screen
  useEffect(() => {
    if (introPhase === 'done') {
      if (nesMusic.isEnabled()) {
        nesMusic.start();
      }
    } else {
      nesMusic.stop();
    }
  }, [introPhase]);

  // Smoothly shift shared CRT tube when intro switches from VHS channel surf to Boot Logo
  const handleIntroActChange = useCallback((act: 'tv' | 'boot') => {
    if (introPhaseRef.current !== 'playing') return;
    if (bootWarpRafRef.current !== null) {
      window.cancelAnimationFrame(bootWarpRafRef.current);
      bootWarpRafRef.current = null;
    }
    const fromCrt = activeCrtRef.current;
    const toCrt = act === 'boot' ? BOOT_LOGO_CRT : VHS_INTRO_CRT;
    const durMs = act === 'boot' ? 750 : 350;
    const startTime = performance.now();

    const step = (now: number) => {
      if (introPhaseRef.current !== 'playing') return;
      const raw = Math.min(1, (now - startTime) / durMs);
      const next = lerpCrtSettings(fromCrt, toCrt, easeInOutCubic(raw));
      activeCrtRef.current = next;
      setBootWarpCrt(next);
      if (raw < 1) {
        bootWarpRafRef.current = window.requestAnimationFrame(step);
      } else {
        bootWarpRafRef.current = null;
      }
    };
    bootWarpRafRef.current = window.requestAnimationFrame(step);
  }, []);

  // Retro CRT Electron-Beam Switch (BIOS -> Cartridge):
  // 1) Boot Logo collapses vertically into a glowing horizontal CRT beam line (0..36%)
  // 2) Peak phosphor flash + NES Start Lock audio chime lands on exact impact frame (36..43%)
  // 3) Twin phosphor scanline edges snap open vertically, unveiling the live NES Start Screen (43..100%)
  const finishIntroSmoothly = useCallback((fromSkip = false) => {
    if (introPhaseRef.current !== 'playing') return;
    if (bootWarpRafRef.current !== null) {
      window.cancelAnimationFrame(bootWarpRafRef.current);
      bootWarpRafRef.current = null;
    }

    setIntroPhase('morphing');
    const startCrt = activeCrtRef.current;
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (sfxEnabledRef.current) {
      if (fromSkip) {
        nesSfx.screenTransition();
      } else {
        playIntroCollapseZip();
      }
    }

    const totalMs = prefersReducedMotion ? 320 : fromSkip ? 680 : 940;
    const collapseEnd = 0.36;
    const flashEnd = 0.43;
    let lockSoundFired = false;
    const startTime = performance.now();

    const step = (now: number) => {
      const raw = Math.min(1, (now - startTime) / totalMs);

      const nextCrt = lerpCrtSettings(
        startCrt,
        crtSettingsRef.current,
        easeInOutCubic(raw)
      );

      if (raw >= 1) {
        bootWarpRafRef.current = null;
        activeCrtRef.current = crtSettingsRef.current;
        setBootWarpCrt(null);
        setMorphFrame(DONE_INTRO_FRAME);
        setIntroPhase('done');
        return;
      }

      if (prefersReducedMotion) {
        const smooth = raw * raw * (3 - 2 * raw);
        setMorphFrame({
          ...DONE_INTRO_FRAME,
          introOpacity: 1 - smooth,
          domOptOpacity: smooth,
        });
      } else if (raw < collapseEnd) {
        // Beat 1: CRT Vertical Deflection Collapse into horizontal electron beam
        const t = raw / collapseEnd;
        const p = t * t * t; // easeInCubic
        const beamRamp = Math.max(0, Math.min(1, (t - 0.42) / 0.58));
        const optRamp = Math.max(0, Math.min(1, (t - 0.5) / 0.5));
        setMorphFrame({
          introOpacity: 1,
          introScaleX: 1 + p * 0.04,
          introScaleY: Math.max(0.006, 1 - p * 0.994),
          gameClipInsetPct: 50,
          gameScaleY: 1.045,
          centerBeamOpacity: beamRamp * beamRamp * (3 - 2 * beamRamp),
          centerBeamScaleY: 0.65 + p * 1.15,
          edgeBeamOffsetVh: 0,
          edgeBeamOpacity: 0,
          reigniteFlashOpacity: 0,
          domOptOpacity: optRamp,
        });
      } else if (raw < flashEnd) {
        // Beat 2: Peak Horizontal Beam Flash + Exact Synchronized NES Start Lock Chime
        if (!lockSoundFired) {
          lockSoundFired = true;
          if (sfxEnabledRef.current && !fromSkip) {
            playIntroStartLock();
          }
        }
        const f = (raw - collapseEnd) / (flashEnd - collapseEnd);
        setMorphFrame({
          introOpacity: 0,
          introScaleX: 1.04,
          introScaleY: 0.006,
          gameClipInsetPct: 49.4 - f * 1.4,
          gameScaleY: 1.045,
          centerBeamOpacity: 1,
          centerBeamScaleY: 1.85 - f * 0.35,
          edgeBeamOffsetVh: f * 2,
          edgeBeamOpacity: f * 0.9,
          reigniteFlashOpacity: 0.36 * f,
          domOptOpacity: 1,
        });
      } else {
        // Beat 3: Twin Phosphor Scanline Edges Snap Open vertically into live NES Start Screen!
        if (!lockSoundFired) {
          lockSoundFired = true;
          if (sfxEnabledRef.current && !fromSkip) {
            playIntroStartLock();
          }
        }
        const u = (raw - flashEnd) / (1 - flashEnd);
        const q = 1 - Math.pow(1 - u, 4); // easeOutQuart snappy arcade open + magnetic settle
        setMorphFrame({
          introOpacity: 0,
          introScaleX: 1,
          introScaleY: 0.006,
          gameClipInsetPct: (1 - q) * 48,
          gameScaleY: 1 + (1 - q) * 0.045,
          centerBeamOpacity: Math.max(0, 1 - u * 4.5),
          centerBeamScaleY: Math.max(0.4, 1.5 - u * 2.5),
          edgeBeamOffsetVh: 2 + q * 48,
          edgeBeamOpacity: Math.pow(1 - u, 1.4) * 0.95,
          reigniteFlashOpacity: Math.pow(1 - u, 2.2) * 0.34,
          domOptOpacity: 1,
        });
      }

      activeCrtRef.current = nextCrt;
      setBootWarpCrt(nextCrt);
      bootWarpRafRef.current = window.requestAnimationFrame(step);
    };

    bootWarpRafRef.current = window.requestAnimationFrame(step);
  }, []);

  const powerOnFromStandby = useCallback(() => {
    if (introPhaseRef.current !== 'standby') return;
    // Synchronously unlock both Web Audio contexts inside the user gesture before frame 0!
    unlockIntroAudio();
    nesSfx.unlock();
    if (sfxEnabled) {
      playIntroPowerClick();
    }
    setIntroPhase('playing');
  }, [sfxEnabled]);

  useEffect(() => {
    if (introPhase === 'standby') {
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        powerOnFromStandby();
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
    if (introPhase !== 'playing') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        unlockIntroAudio();
        nesSfx.unlock();
        finishIntroSmoothly(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [introPhase, finishIntroSmoothly, powerOnFromStandby]);

  // Local clock tick (synced to Host clock on Guests; ONLY Host dispatches timer expiration!)
  useEffect(() => {
    if (view !== 'room') return;
    const id = window.setInterval(() => {
      const syncedNow = Date.now() + clockOffsetMsRef.current;
      setNowMs(syncedNow);
      if (sessionRoleRef.current === 'host') {
        const cur = stateRef.current;
        if (cur.phaseEndsAt !== null && syncedNow >= cur.phaseEndsAt) {
          applyAuthoritativeAction({ type: 'FORCE_EXPIRE_TIMER', now: syncedNow });
        }
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [view, applyAuthoritativeAction]);

  const remainingSeconds =
    state.phaseEndsAt !== null
      ? Math.max(0, Math.ceil((state.phaseEndsAt - nowMs) / 1000))
      : 0;

  const graceRemainingSeconds =
    state.phase === 'MONOLOGUE' && state.phaseStartedAt !== null
      ? Math.max(
        0,
        Math.ceil((state.phaseStartedAt + CURVEBALL_GRACE_MS - nowMs) / 1000)
      )
      : 0;

  // ========================================================
  // REACTIVE SFX & TRANSITION FLASH ON REAL STATE CHANGES
  // ========================================================
  const prevRef = useRef({
    view,
    phase: state.phase,
    turn: state.turnNumber,
    attempt: state.attempt,
    curveballBy: state.curveballTriggeredBy,
    remSec: remainingSeconds,
    graceSec: graceRemainingSeconds,
  });

  useEffect(() => {
    const prev = prevRef.current;

    if (prev.view !== view) {
      setTransitionKey((k) => k + 1);
    }

    if (view === 'room') {
      if (prev.phase !== state.phase || prev.turn !== state.turnNumber) {
        setTransitionKey((k) => k + 1);
        setCurveballDraft('');

        if (prev.phase === 'LOBBY' && state.phase === 'PREP') {
          nesSfx.matchStart();
        } else if (state.phase === 'GAME_OVER') {
          nesSfx.victoryFanfare();
        } else if (prev.phase === 'FINAL_VERDICT' && state.phase === 'PREP') {
          nesSfx.flipReveal();
          if (state.lastTurnSummary) {
            const s = state.lastTurnSummary;
            showToast(
              s.skipped
                ? `${s.speakerName} SKIPPED!`
                : `${s.flipsCount} FLIP${s.flipsCount === 1 ? '' : 'S'}!${s.coSignerBonusAwarded ? ' +CO-SIGNER!' : ''
                }`
            );
          }
        } else {
          nesSfx.screenTransition();
        }
      } else if (
        state.phase === 'PREP' &&
        prev.attempt === 1 &&
        state.attempt === 2
      ) {
        setTransitionKey((k) => k + 1);
        nesSfx.mulligan();
        showToast('MULLIGAN RETRY 2/2!');
      }

      if (prev.curveballBy === null && state.curveballTriggeredBy !== null) {
        const senderName =
          state.players.find((p) => p.id === state.curveballTriggeredBy)?.name ??
          'PLAYER';
        triggerShakeAndAlarm();
        showToast(`CURVEBALL BY ${senderName}!`);
      }

      if (
        state.phase === 'MONOLOGUE' &&
        prev.graceSec > 0 &&
        graceRemainingSeconds === 0
      ) {
        nesSfx.shieldDrop();
        showToast('SHIELD DOWN — CURVEBALL ARMED!');
      }

      if (
        state.phase !== 'LOBBY' &&
        state.phase !== 'GAME_OVER' &&
        remainingSeconds !== prev.remSec
      ) {
        if (remainingSeconds === 0 && prev.remSec > 0) {
          nesSfx.timerExpire();
        } else if (remainingSeconds > 0 && remainingSeconds <= 5) {
          nesSfx.timerUrgent();
        } else if (remainingSeconds > 0 && remainingSeconds < prev.remSec) {
          nesSfx.timerTick();
        }
      }
    }

    prevRef.current = {
      view,
      phase: state.phase,
      turn: state.turnNumber,
      attempt: state.attempt,
      curveballBy: state.curveballTriggeredBy,
      remSec: remainingSeconds,
      graceSec: graceRemainingSeconds,
    };
  }, [
    view,
    state.phase,
    state.turnNumber,
    state.attempt,
    state.curveballTriggeredBy,
    state.lastTurnSummary,
    state.players,
    remainingSeconds,
    graceRemainingSeconds,
    showToast,
    triggerShakeAndAlarm,
  ]);

  // ========================================================
  // OPTIONAL HOST-ONLY BOT AI (ONLY RUNS FOR EXPLICITLY ADDED BOTS)
  // ========================================================
  const currentSpeaker =
    state.players.length > 0 ? state.players[state.speakerIndex] ?? null : null;
  const isHumanSpeaker = Boolean(
    currentSpeaker && currentSpeaker.id === localPlayerId
  );

  // 1. Bot Speaker during PREP (Host-only, ONLY when currentSpeaker.isDummy is true!)
  useEffect(() => {
    if (
      sessionRole !== 'host' ||
      view !== 'room' ||
      state.phase !== 'PREP' ||
      !currentSpeaker
    ) {
      return;
    }
    if (!currentSpeaker.isDummy) {
      setBotSpokenTake('');
      return;
    }

    const simulatedTake =
      state.mode === 'HARDCORE' && state.prompt
        ? state.prompt
        : pickRandom(HARDCORE_TAKES);
    setBotSpokenTake(simulatedTake);

    const t = window.setTimeout(() => {
      applyAuthoritativeAction({
        type: 'SUBMIT_TAKE',
        playerId: currentSpeaker.id,
        take: state.mode === 'HARDCORE' ? state.prompt ?? simulatedTake : '',
      });
    }, 2400);

    return () => window.clearTimeout(t);
  }, [
    sessionRole,
    view,
    state.phase,
    state.turnNumber,
    state.attempt,
    state.mode,
    state.prompt,
    currentSpeaker,
    applyAuthoritativeAction,
  ]);

  // 2. Bot Non-Speakers during CONTROVERSY_CHECK (Host-only)
  useEffect(() => {
    if (
      sessionRole !== 'host' ||
      view !== 'room' ||
      state.phase !== 'CONTROVERSY_CHECK' ||
      !currentSpeaker
    ) {
      return;
    }

    const unvotedBots = state.players.filter(
      (p) =>
        p.isDummy &&
        p.id !== currentSpeaker.id &&
        state.initialVotes[p.id] === undefined
    );
    if (unvotedBots.length === 0) return;

    const bot = unvotedBots[0];
    const delay = 550 + Math.floor(Math.random() * 650);
    const t = window.setTimeout(() => {
      const existingAgrees = Object.values(stateRef.current.initialVotes).filter(
        (v) => v === 'AGREE'
      ).length;
      const vote =
        existingAgrees === 0 && Math.random() < 0.3
          ? 'AGREE'
          : Math.random() < 0.78
            ? 'DISAGREE'
            : 'AGREE';
      applyAuthoritativeAction({
        type: 'CAST_INITIAL_VOTE',
        playerId: bot.id,
        vote,
      });
      nesSfx.toggle();
    }, delay);

    return () => window.clearTimeout(t);
  }, [
    sessionRole,
    view,
    state.phase,
    state.players,
    state.initialVotes,
    currentSpeaker,
    applyAuthoritativeAction,
  ]);

  // 3. Bot behavior during MONOLOGUE (Host-only, ONLY for bots!)
  useEffect(() => {
    if (
      sessionRole !== 'host' ||
      view !== 'room' ||
      state.phase !== 'MONOLOGUE' ||
      !currentSpeaker
    ) {
      return;
    }
    const timers: number[] = [];

    if (!currentSpeaker.isDummy) {
      // Check if any bot skeptic can sabotage a human speaker after grace period
      const eligibleBot = state.players.find(
        (p) =>
          p.isDummy &&
          p.hasCurveball &&
          state.initialVotes[p.id] === 'DISAGREE' &&
          !isSpeakerCurveballImmune(currentSpeaker, state.turnNumber)
      );

      if (eligibleBot && state.curveballTriggeredBy === null) {
        const fireDelay =
          Math.max(0, graceRemainingSeconds) * 1000 +
          2400 +
          Math.floor(Math.random() * 2000);
        timers.push(
          window.setTimeout(() => {
            const cur = stateRef.current;
            if (cur.phase === 'MONOLOGUE' && cur.curveballTriggeredBy === null) {
              applyAuthoritativeAction({
                type: 'TRIGGER_CURVEBALL',
                playerId: eligibleBot.id,
                prompt: pickRandom(CURVEBALL_PROMPTS),
              });
            }
          }, fireDelay)
        );
      }
    } else {
      const quipInterval = window.setInterval(() => {
        setBotQuipIdx((i) => (i + 1) % BOT_VOICE_QUIPS.length);
      }, 3600);

      const finishTimer = window.setTimeout(() => {
        if (stateRef.current.phase === 'MONOLOGUE') {
          applyAuthoritativeAction({
            type: 'END_MONOLOGUE_EARLY',
            playerId: currentSpeaker.id,
          });
        }
      }, 21_000);

      return () => {
        window.clearInterval(quipInterval);
        window.clearTimeout(finishTimer);
      };
    }

    return () => {
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [
    sessionRole,
    view,
    state.phase,
    state.turnNumber,
    state.curveballTriggeredBy,
    state.players,
    state.initialVotes,
    currentSpeaker,
    graceRemainingSeconds,
    applyAuthoritativeAction,
  ]);

  // 4. Bot eligible skeptics during FINAL_VERDICT (Host-only)
  useEffect(() => {
    if (
      sessionRole !== 'host' ||
      view !== 'room' ||
      state.phase !== 'FINAL_VERDICT' ||
      !currentSpeaker
    ) {
      return;
    }

    const unvotedBots = state.players.filter(
      (p) =>
        p.isDummy &&
        p.id !== currentSpeaker.id &&
        state.initialVotes[p.id] === 'DISAGREE' &&
        state.finalVotes[p.id] === undefined
    );
    if (unvotedBots.length === 0) return;

    const bot = unvotedBots[0];
    const delay = 650 + Math.floor(Math.random() * 750);
    const t = window.setTimeout(() => {
      const vote = Math.random() < 0.42 ? 'AGREE' : 'DISAGREE';
      applyAuthoritativeAction({
        type: 'CAST_FINAL_VOTE',
        playerId: bot.id,
        vote,
      });
      nesSfx.toggle();
    }, delay);

    return () => window.clearTimeout(t);
  }, [
    sessionRole,
    view,
    state.phase,
    state.players,
    state.initialVotes,
    state.finalVotes,
    currentSpeaker,
    applyAuthoritativeAction,
  ]);

  // Persist real personal best score, wins, and games played once when a match finishes
  useEffect(() => {
    if (view !== 'room' || state.phase !== 'GAME_OVER') {
      recordedGameOverRef.current = false;
      return;
    }
    if (recordedGameOverRef.current) return;
    recordedGameOverRef.current = true;

    const me = state.players.find((p) => p.id === localPlayerId);
    if (!me) return;
    const topScore = Math.max(...state.players.map((p) => p.score));
    const won = me.score === topScore && state.players.length > 0;
    const result = recordMatchOutcome({
      displayName: me.name,
      score: me.score,
      won,
    });
    setProfile(result.profile);
    setIsNewPersonalBest(result.isNewBest);
  }, [view, state.phase, state.players, localPlayerId]);

  // ========================================================
  // MULTIPLAYER ROOM CONNECTION & PLAYER ACTIONS
  // ========================================================
  const leaveRoomCleanly = useCallback(() => {
    if (stateRef.current.phase === 'LOBBY') {
      if (sessionRoleRef.current === 'guest') {
        sessionRef.current?.sendAction({
          type: 'REMOVE_PLAYER',
          playerId: localPlayerId,
          targetPlayerId: localPlayerId,
        });
      }
    }
    sessionRef.current?.destroy();
    sessionRef.current = null;
    hasJoinedRoomRef.current = false;
    clockOffsetMsRef.current = 0;
    setConnStatus('idle');
    setConnDetail('');
    setConnError(null);
    if (typeof window !== 'undefined' && window.location.hash.includes('join=')) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    setView('start');
  }, [localPlayerId]);

  const handleEnterRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedRoom = normalizeRoomCode(roomCodeInput) || generateRoomCode();
    const cleanedName = playerNameInput.trim().toUpperCase() || 'PLAYER';
    nesSfx.click();

    // Tear down any previous connection before opening a fresh room session
    sessionRef.current?.destroy();
    sessionRef.current = null;
    hasJoinedRoomRef.current = false;
    clockOffsetMsRef.current = 0;
    setConnError(null);

    const updatedProfile = savePlayerIdentity(cleanedName, cleanedRoom);
    setProfile(updatedProfile);
    setRoomCodeInput(cleanedRoom);
    setPlayerNameInput(cleanedName);
    setIsNewPersonalBest(false);

    if (joinAction === 'create') {
      setSessionRole('host');
      sessionRoleRef.current = 'host';

      const fresh = gameReducer(createInitialRoomState(cleanedRoom), {
        type: 'JOIN_ROOM',
        playerId: localPlayerId,
        name: cleanedName,
      });
      stateRef.current = fresh;
      setState(fresh);
      setView('room');

      const session = createMultiplayerSession({
        role: 'host',
        roomCode: cleanedRoom,
        playerId: localPlayerId,
        playerName: cleanedName,
        getAuthoritativeState: () => stateRef.current,
        onGuestAction: (guestAction) => {
          applyAuthoritativeAction(guestAction);
          if (guestAction.type === 'JOIN_ROOM') {
            nesSfx.toggle();
            showToast(`${guestAction.name.toUpperCase()} JOINED!`);
          }
        },
        onStatusChange: (status, detail) => {
          setConnStatus(status);
          if (detail) setConnDetail(detail);
        },
        onError: (msg) => {
          setConnError(msg);
          showToast(msg.toUpperCase().slice(0, 32));
        },
      });
      sessionRef.current = session;
    } else {
    // Guest connecting to an online Host room
      setSessionRole('guest');
      sessionRoleRef.current = 'guest';
      hasJoinedRoomRef.current = false;
      setConnStatus('connecting');
      setConnDetail(`JOINING ${cleanedRoom}...`);

      const session = createMultiplayerSession({
        role: 'guest',
        roomCode: cleanedRoom,
        playerId: localPlayerId,
        playerName: cleanedName,
        onStateReceived: (remoteState, hostNow) => {
          const inRoom = remoteState.players.some((p) => p.id === localPlayerId);

          if (!hasJoinedRoomRef.current && !inRoom) {
            if (remoteState.phase !== 'LOBBY') {
              sessionRef.current?.destroy();
              sessionRef.current = null;
              setConnStatus('error');
              setConnDetail('MATCH IN PROGRESS');
              setConnError('Match already started! Wait for the host to finish or start a new room.');
              return;
            }
            if (remoteState.players.length >= MAX_PLAYERS) {
              sessionRef.current?.destroy();
              sessionRef.current = null;
              setConnStatus('error');
              setConnDetail('ROOM FULL');
              setConnError(`Room ${cleanedRoom} is full (${MAX_PLAYERS}/${MAX_PLAYERS} players).`);
              return;
            }
            return;
          }

          if (hasJoinedRoomRef.current && !inRoom) {
            sessionRef.current?.destroy();
            sessionRef.current = null;
            hasJoinedRoomRef.current = false;
            setConnStatus('idle');
            setConnDetail('');
            setConnError(null);
            setView('start');
            showToast('REMOVED FROM ROOM');
            return;
          }

          hasJoinedRoomRef.current = true;
          clockOffsetMsRef.current = hostNow - Date.now();
          stateRef.current = remoteState;
          setState(remoteState);
          setConnError(null);
          setView('room');
        },
        onStatusChange: (status, detail) => {
          setConnStatus(status);
          if (detail) setConnDetail(detail);
        },
        onError: (msg) => {
          setConnError(msg);
          showToast(msg.toUpperCase().slice(0, 34));
        },
      });
      sessionRef.current = session;
    }
  };

  const handleAddBot = () => {
    if (sessionRole !== 'host' || state.players.length >= MAX_PLAYERS) return;
    const nextProfile = BOT_PROFILES.find(
      (b) => !state.players.some((p) => p.id === b.id)
    );
    const botIdx = state.players.filter((p) => p.isDummy).length + 1;
    const botId = nextProfile?.id ?? `bot_cpu_${Date.now().toString(36)}`;
    const botName = nextProfile?.name ?? `CPU-${botIdx}`;
    nesSfx.toggle();
    applyAuthoritativeAction({
      type: 'JOIN_ROOM',
      playerId: botId,
      name: botName,
      isDummy: true,
    });
    showToast(`BOT ${botName} ADDED`);
  };

  const handleCopyInvite = async () => {
    const url = buildInviteUrl(state.roomCode);
    try {
      await navigator.clipboard.writeText(url);
      nesSfx.click();
      showToast(`INVITE COPIED! (${state.roomCode})`);
    } catch {
      nesSfx.toggle();
      showToast(`SHARE CODE: ${state.roomCode}`);
    }
  };

  const localPlayer = state.players.find((p) => p.id === localPlayerId) ?? null;
  const isLocalHost = Boolean(localPlayer?.isHost || sessionRole === 'host');
  const isDenseRoster = state.players.length > 4;
  const nonSpeakers = currentSpeaker
    ? state.players.filter((p) => p.id !== currentSpeaker.id)
    : [];
  const initialVotesCast = nonSpeakers.filter(
    (p) => state.initialVotes[p.id] !== undefined
  ).length;
  const initialDisagreeCount = nonSpeakers.filter(
    (p) => state.initialVotes[p.id] === 'DISAGREE'
  ).length;
  const initialAgreeCount = nonSpeakers.filter(
    (p) => state.initialVotes[p.id] === 'AGREE'
  ).length;

  const eligibleFinalVoters = currentSpeaker
    ? state.players.filter(
      (p) => p.id !== currentSpeaker.id && state.initialVotes[p.id] === 'DISAGREE'
    )
    : [];
  const finalVotesCast = eligibleFinalVoters.filter(
    (p) => state.finalVotes[p.id] !== undefined
  ).length;

  const prepTotalSec = Math.round((state.timers?.prepMs ?? 10_000) / 1000);
  const monoTotalSec = Math.round((state.timers?.monologueMs ?? 60_000) / 1000);
  const crossTotalSec = Math.round((state.timers?.crossExamMs ?? 30_000) / 1000);

  const prepIsUrgent = remainingSeconds <= 3;
  const monoIsUrgent = remainingSeconds <= 10;
  const monoIsWarn = remainingSeconds <= 20 && !monoIsUrgent;
  const crossIsUrgent = remainingSeconds <= 6;
  const crossIsWarn = remainingSeconds <= 12 && !crossIsUrgent;
  const formatMmSs = (sec: number) => `00:${String(sec).padStart(2, '0')}`;

  const speakerImmune = currentSpeaker
    ? isSpeakerCurveballImmune(currentSpeaker, state.turnNumber)
    : false;

  const canHumanThrowCurveball = Boolean(
    localPlayer &&
    !isHumanSpeaker &&
    state.initialVotes[localPlayer.id] === 'DISAGREE' &&
    localPlayer.hasCurveball &&
    state.curveballTriggeredBy === null &&
    !speakerImmune
  );

  const showActiveRoster =
    view === 'room' && state.phase !== 'LOBBY' && state.phase !== 'GAME_OVER';

  const activeHudName =
    localPlayer?.name ||
    profile.displayName ||
    playerNameInput.trim().toUpperCase() ||
    'GUEST';

  const hudLeftLabel = () => {
    if (showActiveRoster && localPlayer?.hasCurveball) {
      return `1P ${activeHudName} ★`;
    }
    return `1P ${activeHudName}`;
  };

  const hudStageLabel = () => {
    if (view === 'start' || view === 'settings') return formatHiScore(profile.bestScore);
    if (view === 'join') return `BEST ${String(profile.bestScore).padStart(2, '0')} PTS`;
    if (state.phase === 'LOBBY') return `ROOM ${state.roomCode} • ${state.players.length}P`;
    if (state.phase === 'GAME_OVER') return formatHiScore(profile.bestScore);
    return `T${state.turnNumber + 1} ${state.phase.replace('_', ' ')}`;
  };

  const hudRightLabel = () => {
    if (view === 'settings') return 'OPTION MODE';
    if (view === 'join') return roomCodeInput ? `ROOM ${roomCodeInput}` : 'ENTER CODE';
    if (view === 'start' || state.phase === 'GAME_OVER') {
      return `W:${String(profile.wins).padStart(2, '0')} GP:${String(profile.gamesPlayed).padStart(2, '0')}`;
    }
    if (state.phase === 'LOBBY') {
      return `BEST ${String(profile.bestScore).padStart(2, '0')} PTS`;
    }
    if (state.phaseEndsAt !== null) {
      return `TIME ${String(remainingSeconds).padStart(2, '0')}`;
    }
    return localPlayer?.hasCurveball ? 'CB ★ READY' : 'CB USED';
  };

  const renderTakeDisplay = () => {
    if (state.currentTake) {
      return <div className="nes-dialog-text">&ldquo;{state.currentTake}&rdquo;</div>;
    }
    if (!isHumanSpeaker && currentSpeaker) {
      if (botSpokenTake) {
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="nes-voice-pill">
              <span className="nes-voice-dot nes-blink-fast" />
              <span>
                {currentSpeaker.name} ON DISCORD
                {state.mode === 'CATEGORY' && state.prompt
                  ? ` • ${state.prompt.toUpperCase()}`
                  : ''}
              </span>
            </div>
            <div className="nes-dialog-text">&ldquo;{botSpokenTake}&rdquo;</div>
          </div>
        );
      }
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="nes-voice-pill">
            <span className="nes-voice-dot nes-blink-fast" />
            <span>{currentSpeaker.name} LIVE ON DISCORD</span>
          </div>
          <div className="nes-dialog-text">
            {state.mode === 'CATEGORY' && state.prompt
              ? `TOPIC: ${state.prompt.toUpperCase()}`
              : 'FREEFORM TAKE — LISTEN ON MIC!'}
          </div>
        </div>
      );
    }
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="nes-voice-pill">
          <span className="nes-voice-dot nes-blink-fast" />
          <span>YOUR LIVE VOICE PITCH ON DISCORD</span>
        </div>
        <div className="nes-dialog-text">
          {state.mode === 'CATEGORY' && state.prompt
            ? `TOPIC: ${state.prompt.toUpperCase()}`
            : 'FREEFORM TAKE — SPEAKING LIVE ON MIC!'}
        </div>
      </div>
    );
  };

  const activeCrtSettings = bootWarpCrt ?? crtSettings;
  activeCrtRef.current = activeCrtSettings;

  const cabinetContent = (
    <div className="demo-crt-backdrop">
      {transitionKey > 0 && (
        <div key={`flash-${transitionKey}`} className="nes-transition-flash" />
      )}
      {alarmFlashKey > 0 && (
        <div key={`alarm-${alarmFlashKey}`} className="nes-alarm-flash" />
      )}

      <div
        className="demo-game-reveal-wrap"
        style={
          introPhase !== 'done'
            ? {
                clipPath: `inset(${morphFrame.gameClipInsetPct.toFixed(2)}% 0% ${morphFrame.gameClipInsetPct.toFixed(2)}% 0%)`,
                transform: `scaleY(${morphFrame.gameScaleY.toFixed(4)})`,
              }
            : undefined
        }
      >
        <div
          ref={stageRef}
          className="demo-scaled-stage"
          style={{ transform: `scale(${stageScale})` }}
        >
        <div
          className={`nes-cabinet is-scaled-canvas${isShaking ? ' is-shaking' : ''}`}
        >
          <div className={`nes-action-toast${toastVisible ? ' is-visible' : ''}`}>
            {toastText}
          </div>

          {/* TOP ARCADE HUD (Real local player name, personal best HI score & career/match stats) */}
          <div className="nes-top-hud">
            <div className="nes-hud-left">{hudLeftLabel()}</div>
            <div className="nes-hud-center">{hudStageLabel()}</div>
            <div className="nes-hud-right">{hudRightLabel()}</div>
          </div>

          {/* COMPACT ACTIVE PLAYER ROSTER */}
          {showActiveRoster && (
            <div className={`nes-roster-strip${isDenseRoster ? ' is-dense' : ''}`}>
              {state.players.map((p, idx) => {
                const isSpk = idx === state.speakerIndex;
                const isYou = p.id === localPlayerId;
                const votedBadge =
                  (state.phase === 'CONTROVERSY_CHECK' &&
                    !isSpk &&
                    state.initialVotes[p.id] !== undefined) ||
                  (state.phase === 'FINAL_VERDICT' &&
                    !isSpk &&
                    state.finalVotes[p.id] !== undefined);

                return (
                  <div
                    key={p.id}
                    className={`nes-player-box is-compact${isSpk ? ' is-speaker' : ''}${isYou ? ' is-you' : ''
                      }`}
                  >
                    <span>{p.name}</span>
                    <span className="nes-player-badges">
                      {isSpk && <span className="nes-tag nes-tag-mic">M</span>}
                      {p.hasCurveball && <span className="nes-tag nes-tag-cb">★</span>}
                      {votedBadge && <span className="nes-tag nes-tag-voted">✓</span>}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* ANIMATED SCREEN STAGE */}
          <div
            key={`${view}-${state.phase}-${state.turnNumber}-${state.attempt}`}
            className="nes-screen-stage"
          >
            {view === 'room' && state.phase !== 'LOBBY' && connError && (
              <div className="nes-net-banner">
                <span>⚠ {connError}</span>
                <button
                  type="button"
                  className="nes-btn nes-btn-gold"
                  style={{ padding: '4px 8px', fontSize: '0.44rem' }}
                  onClick={() => {
                    nesSfx.back();
                    leaveRoomCleanly();
                  }}
                >
                  ◀ TITLE
                </button>
              </div>
            )}

            {/* START SCREEN */}
            {view === 'start' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16, margin: 'auto 0' }}>
                <div className="nes-plaque nes-plaque-trimmed">
                  <span className="nes-rivet tl" />
                  <span className="nes-rivet tr" />
                  <span className="nes-rivet bl" />
                  <span className="nes-rivet br" />
                  <h1 className="nes-logo-3d">CONTROVERSY</h1>
                  <p className="nes-logo-sub">★ LATE-NIGHT PARTY DEBATE SYSTEM ★</p>
                </div>

                <div className="nes-start-menu">
                  <button
                    type="button"
                    className={`nes-menu-item${startMenuIdx === 0 ? ' is-selected' : ''}`}
                    onMouseEnter={() => {
                      if (startMenuIdx !== 0) nesSfx.hover();
                      setStartMenuIdx(0);
                    }}
                    onClick={() => {
                      nesSfx.click();
                      setConnError(null);
                      setConnStatus('idle');
                      setJoinAction('join');
                      setRoomCodeInput('');
                      setView('join');
                    }}
                  >
                    <span className={`nes-cursor${startMenuIdx === 0 ? ' nes-blink' : ''}`}>
                      {startMenuIdx === 0 ? '▶' : ''}
                    </span>
                    <span>JOIN ROOM</span>
                  </button>
                  <button
                    type="button"
                    className={`nes-menu-item${startMenuIdx === 1 ? ' is-selected' : ''}`}
                    onMouseEnter={() => {
                      if (startMenuIdx !== 1) nesSfx.hover();
                      setStartMenuIdx(1);
                    }}
                    onClick={() => {
                      nesSfx.click();
                      setConnError(null);
                      setConnStatus('idle');
                      setJoinAction('create');
                      setRoomCodeInput(generateRoomCode());
                      setView('join');
                    }}
                  >
                    <span className={`nes-cursor${startMenuIdx === 1 ? ' nes-blink' : ''}`}>
                      {startMenuIdx === 1 ? '▶' : ''}
                    </span>
                    <span>CREATE ROOM</span>
                  </button>
                  <button
                    type="button"
                    className={`nes-menu-item${startMenuIdx === 2 ? ' is-selected' : ''}`}
                    onMouseEnter={() => {
                      if (startMenuIdx !== 2) nesSfx.hover();
                      setStartMenuIdx(2);
                    }}
                    onClick={() => {
                      nesSfx.click();
                      prevViewRef.current = 'start';
                      setTransitionKey((k) => k + 1);
                      setView('settings');
                    }}
                  >
                    <span className={`nes-cursor${startMenuIdx === 2 ? ' nes-blink' : ''}`}>
                      {startMenuIdx === 2 ? '▶' : ''}
                    </span>
                    <span>SETTINGS</span>
                  </button>
                </div>

                <div className="nes-press-start nes-blink">SELECT AN OPTION</div>
              </div>
            )}

            {/* IN-WORLD 1988 NES SETTINGS MENU */}
            {view === 'settings' && (
              <NesSettingsMenu
                crtSettings={activeCrtSettings}
                onChangeCrtSettings={handleManualCrtChange}
                crtEnabled={crtGlassOn}
                onToggleCrtEnabled={setCrtGlassOn}
                enableSvgBarrel={enableSvgBarrel}
                onToggleSvgBarrel={setEnableSvgBarrel}
                sfxEnabled={sfxEnabled}
                onToggleSfxEnabled={setSfxEnabled}
                onTriggerFlash={() => setTransitionKey((k) => k + 1)}
                onBack={() => {
                  setTransitionKey((k) => k + 1);
                  setView(prevViewRef.current);
                }}
              />
            )}

            {/* JOIN / CREATE SCREEN */}
            {view === 'join' && (
              <form
                onSubmit={handleEnterRoom}
                style={{ display: 'flex', flexDirection: 'column', gap: 14, margin: 'auto 0' }}
              >
                <div className="nes-plaque nes-plaque-trimmed">
                  <span className="nes-rivet tl" />
                  <span className="nes-rivet tr" />
                  <span className="nes-rivet bl" />
                  <span className="nes-rivet br" />
                  <div className="nes-stage-kicker">
                    {joinAction === 'create'
                      ? `HOST ONLINE TABLE • ${transportLabel} MULTIPLAYER`
                      : `JOIN ONLINE TABLE • ${transportLabel} MULTIPLAYER`}
                  </div>
                  <h2 className="nes-stage-title">
                    {joinAction === 'create' ? 'CREATE TABLE' : 'JOIN TABLE'}
                  </h2>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 12,
                      marginTop: 16,
                    }}
                  >
                    <div className="nes-field">
                      <label htmlFor="demo-room">ROOM CODE</label>
                      <input
                        id="demo-room"
                        className="nes-input"
                        placeholder="E.G. K7P4"
                        value={roomCodeInput}
                        onChange={(e) => setRoomCodeInput(normalizeRoomCode(e.target.value))}
                        required
                      />
                    </div>
                    <div className="nes-field">
                      <label htmlFor="demo-name">YOUR NAME</label>
                      <input
                        id="demo-name"
                        className="nes-input"
                        placeholder="ENTER NAME"
                        value={playerNameInput}
                        onChange={(e) => setPlayerNameInput(e.target.value.toUpperCase().slice(0, 14))}
                        required
                      />
                    </div>
                  </div>

                  {profile.recentNames.length > 0 && (
                    <div className="nes-saved-names-row">
                      <span className="nes-saved-names-label">SAVED:</span>
                      {profile.recentNames.map((savedName) => (
                        <button
                          key={savedName}
                          type="button"
                          className={`nes-saved-name-chip${
                            playerNameInput.trim().toUpperCase() === savedName
                              ? ' is-active'
                              : ''
                          }`}
                          onClick={() => {
                            nesSfx.toggle();
                            setPlayerNameInput(savedName);
                          }}
                        >
                          {savedName}
                        </button>
                      ))}
                    </div>
                  )}

                  {connError && (
                    <div className="nes-net-error" style={{ marginTop: 12 }}>
                      ⚠ {connError}
                    </div>
                  )}

                  <div className="nes-btn-row" style={{ marginTop: 16 }}>
                    <button
                      type="submit"
                      className="nes-btn nes-btn-red"
                      disabled={connStatus === 'connecting'}
                    >
                      {connStatus === 'connecting'
                        ? `⏳ ${connDetail || 'CONNECTING...'}`
                        : joinAction === 'create'
                          ? '▶ HOST ROOM'
                          : '▶ JOIN ROOM'}
                    </button>
                    <button
                      type="button"
                      className="nes-btn nes-btn-blue"
                      onClick={() => {
                        nesSfx.back();
                        leaveRoomCleanly();
                      }}
                    >
                      ◀ TITLE
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* LOBBY */}
            {view === 'room' && state.phase === 'LOBBY' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="nes-plaque">
                  <div className="nes-lobby-top-bar">
                    <div>
                      <div className="nes-stage-kicker">
                        ROOM {state.roomCode} // {state.players.length}/{MAX_PLAYERS} PLAYERS (MIN {MIN_PLAYERS})
                      </div>
                      <h2 className="nes-stage-title">PLAYER &amp; MODE SELECT</h2>
                    </div>

                    <div className="nes-lobby-net-actions">
                      <span
                        className={`nes-net-pill${
                          connStatus === 'connected'
                            ? ' is-online'
                            : connStatus === 'error'
                              ? ' is-err'
                              : ''
                        }`}
                      >
                        <span className="nes-net-dot" />
                        <span>{connDetail || (connStatus === 'connected' ? 'ONLINE' : 'SYNCING...')}</span>
                      </span>
                      <button
                        type="button"
                        className="nes-btn nes-btn-gold"
                        style={{ padding: '5px 9px', fontSize: '0.48rem' }}
                        onClick={handleCopyInvite}
                      >
                        📋 COPY INVITE
                      </button>
                    </div>
                  </div>

                  {connError && (
                    <div className="nes-net-error" style={{ marginTop: 8 }}>
                      ⚠ {connError}
                    </div>
                  )}

                  <div className="nes-lobby-roster">
                    {state.players.map((p, idx) => (
                      <div
                        key={p.id}
                        className={`nes-player-box is-compact nes-stagger${
                          p.isHost ? ' is-speaker' : ''
                        }${p.id === localPlayerId ? ' is-you' : ''}`}
                        style={{ animationDelay: `${Math.min(idx, 7) * 32}ms` }}
                      >
                        <span>
                          {p.name}
                          {p.isDummy ? ' [BOT]' : ''}
                        </span>
                        <span className="nes-player-badges">
                          {p.isHost && <span className="nes-tag nes-tag-mic">HOST</span>}
                          <span className="nes-tag nes-tag-cb">★</span>
                          {isLocalHost && !p.isHost && (
                            <button
                              type="button"
                              className="nes-kick-btn"
                              title={`Remove ${p.name}`}
                              onClick={() => {
                                nesSfx.back();
                                dispatch({
                                  type: 'REMOVE_PLAYER',
                                  playerId: localPlayerId,
                                  targetPlayerId: p.id,
                                });
                              }}
                            >
                              ×
                            </button>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="nes-mode-grid">
                  {(['FREEFORM', 'CATEGORY', 'HARDCORE'] as GameMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      disabled={!isLocalHost}
                      className={`nes-mode-btn${state.mode === m ? ' is-active' : ''}`}
                      onClick={() => {
                        if (!isLocalHost) return;
                        nesSfx.modeSelect();
                        dispatch({
                          type: 'SELECT_MODE',
                          playerId: localPlayerId,
                          mode: m,
                        });
                      }}
                    >
                      <span className="nes-mode-title">
                        {state.mode === m ? '▶ ' : ''}
                        {m}
                      </span>
                      <span className="nes-dialog-sub">
                        {m === 'FREEFORM'
                          ? 'Pitch any take on mic'
                          : m === 'CATEGORY'
                            ? 'Random topic on mic'
                            : 'Assigned wild take'}
                      </span>
                    </button>
                  ))}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: '0.52rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ color: '#3cbcfe' }}>PREP:</span>
                      {[10, 15, 20].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          disabled={!isLocalHost}
                          className={`nes-btn${prepTotalSec === sec ? ' nes-btn-gold' : ''}`}
                          style={{ padding: '4px 6px', fontSize: '0.48rem' }}
                          onClick={() => {
                            if (!isLocalHost) return;
                            nesSfx.toggle();
                            dispatch({
                              type: 'SET_TIMERS',
                              playerId: localPlayerId,
                              timers: { prepMs: sec * 1000 },
                            });
                          }}
                        >
                          {sec}S
                        </button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ color: '#3cbcfe' }}>MONO:</span>
                      {[30, 60, 90].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          disabled={!isLocalHost}
                          className={`nes-btn${monoTotalSec === sec ? ' nes-btn-gold' : ''}`}
                          style={{ padding: '4px 6px', fontSize: '0.48rem' }}
                          onClick={() => {
                            if (!isLocalHost) return;
                            nesSfx.toggle();
                            dispatch({
                              type: 'SET_TIMERS',
                              playerId: localPlayerId,
                              timers: { monologueMs: sec * 1000 },
                            });
                          }}
                        >
                          {sec}S
                        </button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ color: '#3cbcfe' }}>EXAM:</span>
                      {[15, 30, 45].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          disabled={!isLocalHost}
                          className={`nes-btn${crossTotalSec === sec ? ' nes-btn-gold' : ''}`}
                          style={{ padding: '4px 6px', fontSize: '0.48rem' }}
                          onClick={() => {
                            if (!isLocalHost) return;
                            nesSfx.toggle();
                            dispatch({
                              type: 'SET_TIMERS',
                              playerId: localPlayerId,
                              timers: { crossExamMs: sec * 1000 },
                            });
                          }}
                        >
                          {sec}S
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {isLocalHost && (
                      <button
                        type="button"
                        className="nes-btn nes-btn-blue"
                        style={{ padding: '7px 10px', fontSize: '0.52rem' }}
                        disabled={state.players.length >= MAX_PLAYERS}
                        onClick={handleAddBot}
                      >
                        + BOT
                      </button>
                    )}
                    <button
                      type="button"
                      className="nes-btn"
                      style={{ padding: '7px 10px', fontSize: '0.52rem' }}
                      onClick={() => {
                        nesSfx.back();
                        leaveRoomCleanly();
                      }}
                    >
                      LEAVE
                    </button>
                    {isLocalHost ? (
                      <button
                        type="button"
                        className="nes-btn nes-btn-red"
                        style={{ padding: '7px 12px', fontSize: '0.56rem' }}
                        disabled={state.players.length < MIN_PLAYERS}
                        onClick={() =>
                          dispatch({ type: 'START_GAME', playerId: localPlayerId })
                        }
                      >
                        {state.players.length < MIN_PLAYERS
                          ? `NEED ${MIN_PLAYERS - state.players.length} MORE`
                          : '▶ START MATCH'}
                      </button>
                    ) : (
                      <span className="nes-waiting-host-pill nes-blink">
                        WAITING FOR HOST...
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* PREP PHASE */}
            {view === 'room' && state.phase === 'PREP' && currentSpeaker && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {state.attempt === 2 && (
                  <div className="nes-banner-gold nes-banner-drop">
                    <div className="nes-stage-kicker" style={{ marginBottom: 2 }}>
                      !! MULLIGAN RETRY — ATTEMPT 2 OF 2 !!
                    </div>
                    <div className="nes-dialog-sub">
                      TOO AGREEABLE! PITCH A SPICIER TAKE OR TURN SKIPS!
                    </div>
                  </div>
                )}

                <div className="nes-plaque nes-plaque-trimmed">
                  <span className="nes-rivet tl" />
                  <span className="nes-rivet tr" />
                  <div className="nes-stage-kicker">
                    TURN {state.turnNumber + 1} • ATTEMPT {state.attempt}/2 • MODE: {state.mode}
                  </div>
                  <h2 className="nes-stage-title">
                    {isHumanSpeaker
                      ? 'YOUR TURN — PREP FOR MIC!'
                      : `${currentSpeaker.name} IS PREPPING A TAKE...`}
                  </h2>

                  <div className="nes-prep-stage">
                    <div
                      className="nes-prep-cells"
                      style={{ gridTemplateColumns: `repeat(${prepTotalSec}, 1fr)` }}
                    >
                      {Array.from({ length: prepTotalSec }, (_, i) => {
                        const filled = i < remainingSeconds;
                        return (
                          <div
                            key={i}
                            className={`nes-prep-cell${filled ? ' is-filled' : ''}${filled && prepIsUrgent ? ' is-urgent' : ''
                              }`}
                          />
                        );
                      })}
                    </div>

                    {isHumanSpeaker ? (
                      <>
                        <div className="nes-category-box nes-card-swap">
                          <div className="nes-category-label">
                            {state.mode === 'CATEGORY'
                              ? 'YOUR ASSIGNED CATEGORY • PITCH ON MIC'
                              : state.mode === 'HARDCORE'
                                ? 'SECRET HARDCORE TAKE • READ ALOUD ON MIC'
                                : 'FREEFORM MODE • NO TYPING NEEDED'}
                          </div>
                          {state.mode === 'HARDCORE' && state.prompt ? (
                            <div className="nes-dialog-text">&ldquo;{state.prompt}&rdquo;</div>
                          ) : (
                            <>
                              <div className="nes-category-value">
                                {state.mode === 'CATEGORY' && state.prompt
                                  ? state.prompt.toUpperCase()
                                  : 'THINK OF ANY HOT TAKE!'}
                              </div>
                              <div className="nes-dialog-sub" style={{ marginTop: 8 }}>
                                SAY IT OUT LOUD ON VOICE / DISCORD, THEN START THE CHECK!
                              </div>
                            </>
                          )}
                        </div>

                        <div className="nes-btn-row">
                          <button
                            type="button"
                            className="nes-btn nes-btn-red"
                            onClick={() => {
                              nesSfx.click();
                              dispatch({
                                type: 'SUBMIT_TAKE',
                                playerId: localPlayerId,
                              });
                            }}
                          >
                            ▶ I&apos;M READY — START CHECK!
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="nes-category-box">
                        <div className="nes-category-label">
                          {state.mode === 'CATEGORY' && state.prompt
                            ? `ROUND TOPIC: ${state.prompt.toUpperCase()}`
                            : state.mode === 'HARDCORE'
                              ? `SECRET HARDCORE TAKE ASSIGNED TO ${currentSpeaker.name}`
                              : 'FREEFORM ROUND — ANYTHING GOES'}
                        </div>
                        <div className="nes-dialog-text">
                          LISTEN UP ON DISCORD / VOICE!
                        </div>
                        <div className="nes-dialog-sub nes-blink" style={{ marginTop: 6 }}>
                          {currentSpeaker.name} IS ABOUT TO PITCH...
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* CONTROVERSY CHECK */}
            {view === 'room' &&
              state.phase === 'CONTROVERSY_CHECK' &&
              currentSpeaker && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="nes-plaque">
                    <div className="nes-stage-kicker">
                      CONTROVERSY CHECK // NEEDS &gt;50% DISAGREE TO ADVANCE
                    </div>
                    {renderTakeDisplay()}
                  </div>

                  <div>
                    <div className="nes-meter-head">
                      <span style={{ color: '#ff8870' }}>
                        DISAGREE ({initialDisagreeCount})
                      </span>
                      <span style={{ color: '#f8b800' }}>
                        {initialVotesCast} / {nonSpeakers.length} VOTED
                      </span>
                      <span style={{ color: '#78f878' }}>
                        AGREE ({initialAgreeCount})
                      </span>
                    </div>
                    <div className="nes-meter-bar">
                      <div
                        className="nes-meter-fill"
                        style={{
                          transform: `scaleX(${initialVotesCast > 0
                            ? initialDisagreeCount / Math.max(1, initialVotesCast)
                            : 0.5
                            })`,
                        }}
                      />
                    </div>
                  </div>

                  {isHumanSpeaker ? (
                    <div className="nes-banner-cyan nes-banner-drop">
                      <div className="nes-dialog-sub">
                        THE TABLE IS VOTING ON YOUR TAKE... ({initialVotesCast} /{' '}
                        {nonSpeakers.length})
                      </div>
                    </div>
                  ) : (
                    <div className="nes-vote-grid">
                      <button
                        type="button"
                        className={`nes-btn ${state.initialVotes[localPlayerId] === 'AGREE'
                          ? 'nes-btn-green'
                          : ''
                          }`}
                        onClick={() => {
                          nesSfx.voteAgree();
                          dispatch({
                            type: 'CAST_INITIAL_VOTE',
                            playerId: localPlayerId,
                            vote: 'AGREE',
                          });
                        }}
                      >
                        {state.initialVotes[localPlayerId] === 'AGREE' ? '▶ ' : ''}AGREE
                      </button>
                      <button
                        type="button"
                        className={`nes-btn ${state.initialVotes[localPlayerId] === 'DISAGREE'
                          ? 'nes-btn-red'
                          : ''
                          }`}
                        onClick={() => {
                          nesSfx.voteDisagree();
                          dispatch({
                            type: 'CAST_INITIAL_VOTE',
                            playerId: localPlayerId,
                            vote: 'DISAGREE',
                          });
                        }}
                      >
                        {state.initialVotes[localPlayerId] === 'DISAGREE' ? '▶ ' : ''}
                        DISAGREE
                      </button>
                    </div>
                  )}
                </div>
              )}

            {/* MONOLOGUE */}
            {view === 'room' && state.phase === 'MONOLOGUE' && currentSpeaker && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  className={`nes-plaque nes-plaque-trimmed nes-timer-plaque${monoIsUrgent ? ' is-urgent' : ''
                    }`}
                >
                  <span className="nes-rivet tl" />
                  <span className="nes-rivet tr" />
                  <span className="nes-rivet bl" />
                  <span className="nes-rivet br" />

                  <div className="nes-timer-top-row">
                    <span className="nes-timer-mode-badge">
                      {currentSpeaker.name} ON MIC • {state.mode}
                    </span>
                    {monoIsUrgent ? (
                      <span className="nes-timer-status-badge is-hurry nes-blink-fast nes-badge-pop">
                        !! HURRY UP !!
                      </span>
                    ) : graceRemainingSeconds > 0 ? (
                      <span className="nes-timer-status-badge is-grace">
                        SHIELD: {graceRemainingSeconds}S GRACE
                      </span>
                    ) : (
                      <span className="nes-timer-status-badge is-armed nes-blink nes-badge-pop">
                        ⚡ CURVEBALL ARMED
                      </span>
                    )}
                  </div>

                  <div className="nes-timer-hero">
                    <div
                      key={monoIsUrgent ? `dm-${remainingSeconds}` : 'dm-steady'}
                      className={`nes-timer-digits${monoIsUrgent
                        ? ' is-urgent nes-digit-beat'
                        : monoIsWarn
                          ? ' is-warn'
                          : ''
                        }`}
                    >
                      {formatMmSs(remainingSeconds)}
                    </div>
                  </div>

                  <div>
                    <div className="nes-timer-cells">
                      {Array.from({ length: 20 }, (_, i) => {
                        const filledCount = Math.ceil(
                          (remainingSeconds / monoTotalSec) * 20
                        );
                        const filled = i < filledCount;
                        const graceThreshold = Math.floor(
                          ((monoTotalSec - 15) / monoTotalSec) * 20
                        );
                        const isGraceCell = i >= graceThreshold;
                        return (
                          <div
                            key={i}
                            className={`nes-timer-cell${filled ? ' is-filled' : ''}${filled && monoIsUrgent
                              ? ' is-urgent'
                              : filled && monoIsWarn
                                ? ' is-warn'
                                : filled && isGraceCell
                                  ? ' is-grace-zone'
                                  : ''
                              }`}
                          />
                        );
                      })}
                    </div>
                    <div className="nes-timer-scale" style={{ marginTop: 4 }}>
                      <span>00S</span>
                      <span>
                        {state.coSignerId
                          ? `CO-SIGNER: ${state.players.find((p) => p.id === state.coSignerId)?.name ??
                          'LOCKED'
                          }`
                          : 'NO CO-SIGNER'}
                      </span>
                      <span style={{ color: '#78f878' }}>{monoTotalSec}S (15S SHIELD)</span>
                    </div>
                  </div>

                  {!isHumanSpeaker && (
                    <div className="nes-timer-substrip">
                      <div className="nes-dialog-sub" style={{ fontSize: '1.15rem' }}>
                        {currentSpeaker.isDummy
                          ? `🎙 ${currentSpeaker.name}: ${BOT_VOICE_QUIPS[botQuipIdx]}`
                          : `🎙 ${currentSpeaker.name} IS ARGUING LIVE ON VOICE — LISTEN IN!`}
                      </div>
                    </div>
                  )}
                </div>

                {state.curveballPrompt && (
                  <div className="nes-boss-curveball">
                    <div className="nes-boss-header nes-blink-fast">
                      !! WARNING: CURVEBALL ACTIVATED BY{' '}
                      {state.players.find((p) => p.id === state.curveballTriggeredBy)
                        ?.name ?? 'SKEPTIC'}{' '}
                      !!
                    </div>
                    <div className="nes-dialog-text" style={{ fontSize: '1.35rem' }}>
                      &ldquo;{state.curveballPrompt}&rdquo;
                    </div>
                  </div>
                )}

                {isHumanSpeaker ? (
                  <div className="nes-btn-row">
                    <button
                      type="button"
                      className="nes-btn nes-btn-red"
                      onClick={() => {
                        nesSfx.click();
                        dispatch({
                          type: 'END_MONOLOGUE_EARLY',
                          playerId: localPlayerId,
                        });
                      }}
                    >
                      ▶ END MONOLOGUE EARLY
                    </button>
                  </div>
                ) : state.initialVotes[localPlayerId] !== 'DISAGREE' ? (
                  <div className="nes-banner-cyan nes-banner-drop">
                    <div className="nes-dialog-sub">
                      YOU VOTED AGREE — CURVEBALLS ARE LOCKED FOR THIS TURN!
                    </div>
                  </div>
                ) : canHumanThrowCurveball ? (
                  <div className="nes-cb-composer nes-banner-drop">
                    <div className="nes-cb-composer-head">
                      <span>⚡ TYPE YOUR CURVEBALL SABOTAGE</span>
                      <span
                        style={{
                          color: graceRemainingSeconds > 0 ? '#3cbcfe' : '#78f878',
                        }}
                      >
                        {graceRemainingSeconds > 0
                          ? `UNLOCKS IN ${graceRemainingSeconds}S`
                          : 'SHIELD DOWN — FIRE!'}
                      </span>
                    </div>
                    <div className="nes-cb-input-row">
                      <input
                        className="nes-input"
                        type="text"
                        value={curveballDraft}
                        onChange={(e) => setCurveballDraft(e.target.value)}
                        placeholder={`Sabotage ${currentSpeaker.name}...`}
                      />
                      <button
                        type="button"
                        className="nes-btn nes-btn-blue"
                        onClick={() => {
                          nesSfx.toggle();
                          setCurveballDraft(pickRandom(CURVEBALL_PROMPTS));
                        }}
                      >
                        IDEA
                      </button>
                      <button
                        type="button"
                        className="nes-btn nes-btn-gold"
                        disabled={graceRemainingSeconds > 0 || !curveballDraft.trim()}
                        onClick={() => {
                          if (!curveballDraft.trim()) return;
                          dispatch({
                            type: 'TRIGGER_CURVEBALL',
                            playerId: localPlayerId,
                            prompt: curveballDraft,
                          });
                          setCurveballDraft('');
                        }}
                      >
                        {graceRemainingSeconds > 0
                          ? `LOCKED (${graceRemainingSeconds}S)`
                          : '▶ FIRE!'}
                      </button>
                    </div>
                  </div>
                ) : (
                  !state.curveballPrompt && (
                    <div className="nes-banner-cyan">
                      <div className="nes-dialog-sub">
                        {speakerImmune
                          ? `${currentSpeaker.name} HAS ROTATION IMMUNITY THIS TURN.`
                          : 'NO CURVEBALL AVAILABLE — FLIP ON VERDICT TO RELOAD!'}
                      </div>
                    </div>
                  )
                )}
              </div>
            )}

            {/* CROSS-EXAMINATION */}
            {view === 'room' && state.phase === 'CROSS_EXAM' && currentSpeaker && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div
                  className={`nes-plaque nes-plaque-trimmed nes-timer-plaque${crossIsUrgent ? ' is-urgent' : ''
                    }`}
                >
                  <span className="nes-rivet tl" />
                  <span className="nes-rivet tr" />
                  <span className="nes-rivet bl" />
                  <span className="nes-rivet br" />

                  <div className="nes-timer-top-row">
                    <span className="nes-timer-mode-badge">
                      OPEN FLOOR // CROSS-EXAMINATION
                    </span>
                    {crossIsUrgent ? (
                      <span className="nes-timer-status-badge is-hurry nes-blink-fast nes-badge-pop">
                        !! FINAL SECONDS !!
                      </span>
                    ) : (
                      <span className="nes-timer-status-badge is-armed">
                        CHALLENGE {currentSpeaker.name} ON MIC!
                      </span>
                    )}
                  </div>

                  <div className="nes-timer-hero">
                    <div className="nes-side-eq is-cyan" aria-hidden="true">
                      {[0.05, 0.25, 0.45, 0.15].map((d, i) => (
                        <div
                          key={i}
                          className="nes-side-eq-bar"
                          style={{ animationDelay: `${d}s` }}
                        />
                      ))}
                    </div>

                    <div
                      key={crossIsUrgent ? `dc-${remainingSeconds}` : 'dc-steady'}
                      className={`nes-timer-digits${crossIsUrgent
                        ? ' is-urgent nes-digit-beat'
                        : crossIsWarn
                          ? ' is-warn'
                          : ''
                        }`}
                    >
                      {formatMmSs(remainingSeconds)}
                    </div>

                    <div className="nes-side-eq is-gold" aria-hidden="true">
                      {[0.3, 0.1, 0.4, 0.2].map((d, i) => (
                        <div
                          key={i}
                          className="nes-side-eq-bar"
                          style={{ animationDelay: `${d}s` }}
                        />
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="nes-timer-cells">
                      {Array.from({ length: 20 }, (_, i) => {
                        const filledCount = Math.ceil(
                          (remainingSeconds / crossTotalSec) * 20
                        );
                        const filled = i < filledCount;
                        return (
                          <div
                            key={i}
                            className={`nes-timer-cell${filled ? ' is-filled' : ''}${filled && crossIsUrgent
                              ? ' is-urgent'
                              : filled && crossIsWarn
                                ? ' is-warn'
                                : ''
                              }`}
                          />
                        );
                      })}
                    </div>
                    <div className="nes-timer-scale" style={{ marginTop: 4 }}>
                      <span style={{ color: '#3cbcfe' }}>SKEPTICS</span>
                      <span>FINAL VERDICT ON 00:00</span>
                      <span style={{ color: '#f8b800' }}>{currentSpeaker.name}</span>
                    </div>
                  </div>
                </div>

                {isLocalHost || isHumanSpeaker ? (
                  <div className="nes-btn-row">
                    <button
                      type="button"
                      className="nes-btn nes-btn-gold"
                      onClick={() => {
                        nesSfx.click();
                        dispatch({ type: 'FORCE_EXPIRE_TIMER' });
                      }}
                    >
                      ▶ READY FOR FINAL VERDICT
                    </button>
                  </div>
                ) : (
                  <div className="nes-banner-cyan nes-banner-drop">
                    <div className="nes-dialog-sub">
                      OPEN CROSS-EXAM ON VOICE — CHALLENGE {currentSpeaker.name} BEFORE VERDICT!
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* FINAL VERDICT */}
            {view === 'room' && state.phase === 'FINAL_VERDICT' && currentSpeaker && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="nes-plaque">
                  <div className="nes-stage-kicker">
                    FINAL VERDICT // SKEPTICS VOTED: {finalVotesCast} /{' '}
                    {eligibleFinalVoters.length}
                  </div>
                  {renderTakeDisplay()}
                </div>

                {!isHumanSpeaker &&
                  state.initialVotes[localPlayerId] === 'DISAGREE' ? (
                  <>
                    <div className="nes-banner-gold nes-banner-drop">
                      <div className="nes-dialog-sub">
                        DID {currentSpeaker.name} FLIP YOU? AGREEING RELOADS YOUR CURVEBALL!
                      </div>
                    </div>
                    <div className="nes-vote-grid">
                      <button
                        type="button"
                        className={`nes-btn ${state.finalVotes[localPlayerId] === 'AGREE'
                          ? 'nes-btn-green'
                          : ''
                          }`}
                        onClick={() => {
                          nesSfx.flipReveal();
                          dispatch({
                            type: 'CAST_FINAL_VOTE',
                            playerId: localPlayerId,
                            vote: 'AGREE',
                          });
                        }}
                      >
                        ▶ FLIP TO AGREE (+CB)
                      </button>
                      <button
                        type="button"
                        className={`nes-btn ${state.finalVotes[localPlayerId] === 'DISAGREE'
                          ? 'nes-btn-red'
                          : ''
                          }`}
                        onClick={() => {
                          nesSfx.voteDisagree();
                          dispatch({
                            type: 'CAST_FINAL_VOTE',
                            playerId: localPlayerId,
                            vote: 'DISAGREE',
                          });
                        }}
                      >
                        ▶ HOLD DISAGREE
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="nes-banner-cyan nes-banner-drop">
                    <div className="nes-dialog-sub">
                      {isHumanSpeaker
                        ? `WAITING FOR ${eligibleFinalVoters.length} SKEPTIC(S) TO CAST FINAL VERDICT...`
                        : 'ONLY INITIAL DISAGREE VOTERS CAST A FINAL VERDICT...'}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* GAME OVER — HIGH SCORE */}
            {view === 'room' && state.phase === 'GAME_OVER' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, margin: 'auto 0' }}>
                <div className="nes-plaque nes-plaque-trimmed">
                  <span className="nes-rivet tl" />
                  <span className="nes-rivet tr" />
                  <span className="nes-rivet bl" />
                  <span className="nes-rivet br" />
                  <div className="nes-stage-kicker">
                    ALL ROUNDS CLEAR // {formatHiScore(profile.bestScore)}
                  </div>
                  <h2 className="nes-stage-title">
                    {isNewPersonalBest ? '★ NEW PERSONAL BEST! ★' : '★ FINAL HIGH SCORES ★'}
                  </h2>

                  <div className="nes-score-table" style={{ marginTop: 14 }}>
                    {[...state.players]
                      .sort((a, b) => b.score - a.score)
                      .map((p, i) => (
                        <div
                          key={p.id}
                          className={`nes-score-row nes-stagger${i === 0 ? ' is-first' : ''}`}
                          style={{ animationDelay: `${Math.min(i, 7) * 40}ms` }}
                        >
                          <span>
                            {i === 0 ? '👑 ' : `#${i + 1} `}
                            {p.name}
                            {p.id === localPlayerId ? ' (YOU)' : ''}
                          </span>
                          <span>{String(p.score).padStart(4, '0')} PTS</span>
                        </div>
                      ))}
                  </div>

                  <div className="nes-btn-row" style={{ marginTop: 16 }}>
                    {isLocalHost ? (
                      <button
                        type="button"
                        className="nes-btn nes-btn-red"
                        onClick={() => {
                          nesSfx.click();
                          dispatch({ type: 'RESET_ROOM' });
                        }}
                      >
                        ▶ PLAY AGAIN
                      </button>
                    ) : (
                      <span className="nes-waiting-host-pill nes-blink">
                        WAITING FOR HOST TO REMATCH...
                      </span>
                    )}
                    <button
                      type="button"
                      className="nes-btn nes-btn-gold"
                      onClick={() => {
                        nesSfx.back();
                        leaveRoomCleanly();
                      }}
                    >
                      ▶ LEAVE ROOM
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* NES FOOTER */}
          <div className="nes-footer">
            © 1988 CONTROVERSY ENTERTAINMENT • LATE-NIGHT PARTY DEBATE
          </div>
        </div>
      </div>
      </div>

      {/* Embedded Intro Layer inside the EXACT SAME single <CrtDomWrapper> as the live game */}
      {introPhase !== 'done' && (
        <>
          {morphFrame.introOpacity > 0.005 && (
            <div
              className="demo-intro-layer"
              style={{
                opacity: morphFrame.introOpacity,
                transform: `scale(${morphFrame.introScaleX.toFixed(4)}, ${morphFrame.introScaleY.toFixed(4)})`,
                pointerEvents: introPhase === 'morphing' ? 'none' : 'auto',
              }}
            >
              <CrtIntroCanvas
                concept="master"
                replayKey={0}
                remoteChannel={0}
                remotePowered={true}
                soundEnabled={sfxEnabled}
                fullscreen
                embedInDomCrt
                useIntroWebglFilter={crtGlassOn}
                standby={introPhase === 'standby'}
                onStandbyPowerOn={powerOnFromStandby}
                onIntroActChange={handleIntroActChange}
                onSeamlessBootMorphStart={() => finishIntroSmoothly(false)}
              />
            </div>
          )}

          {/* Phosphor Ignition Bloom & CRT Horizontal Electron Beams (all bend inside the curved glass!) */}
          {morphFrame.reigniteFlashOpacity > 0.005 && (
            <div
              className="demo-crt-reignite-flash"
              style={{ opacity: morphFrame.reigniteFlashOpacity }}
            />
          )}
          {morphFrame.centerBeamOpacity > 0.005 && (
            <div
              className="demo-crt-beam-center"
              style={{
                opacity: morphFrame.centerBeamOpacity,
                transform: `scaleY(${morphFrame.centerBeamScaleY.toFixed(3)})`,
              }}
            />
          )}
          {morphFrame.edgeBeamOpacity > 0.005 && (
            <>
              <div
                className="demo-crt-beam-edge"
                style={{
                  opacity: morphFrame.edgeBeamOpacity,
                  transform: `translateY(${(-morphFrame.edgeBeamOffsetVh).toFixed(2)}vh)`,
                }}
              />
              <div
                className="demo-crt-beam-edge"
                style={{
                  opacity: morphFrame.edgeBeamOpacity,
                  transform: `translateY(${morphFrame.edgeBeamOffsetVh.toFixed(2)}vh)`,
                }}
              />
            </>
          )}
        </>
      )}
    </div>
  );

  // Cross-fade DOM optical layers cleanly as the Boot Logo collapses into the electron beam
  const domOpticalOpacity = introPhase !== 'done' ? morphFrame.domOptOpacity : 1;

  return (
    <div className="demo-fullscreen-shell">
      <CrtDomWrapper
        settings={activeCrtSettings}
        enableSvgBarrel={enableSvgBarrel}
        bypass={!crtGlassOn}
        fullscreen
        opticalOpacity={domOpticalOpacity}
        outerBezelStyle="void"
        blendEdgesToDark={false}
      >
        {cabinetContent}
      </CrtDomWrapper>

      {introPhase === 'playing' && (
        <div className="demo-intro-hint">ESC / SPACE TO SKIP INTRO</div>
      )}
    </div>
  );
}
