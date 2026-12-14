import { useCallback, useEffect, useRef, useState } from 'react';
import { nesMusic } from '../../audio/nesMusic';
import { nesSfx } from '../../audio/nesSfx';
import {
  CRT_PRESETS,
  lerpCrtSettings,
  type CrtSettings,
} from '../crt/crtShader';

export type CrtTransitionStyle = 'morph' | 'zap';

interface EssentialPreset {
  id: string;
  label: string;
  tag: string;
  settings: CrtSettings;
}

const ESSENTIAL_CRT_PRESETS: EssentialPreset[] = [
  {
    id: 'nes-arcade',
    label: 'ARCADE',
    tag: 'SIGNATURE',
    settings: CRT_PRESETS.find((p) => p.id === 'nes-arcade')!.settings,
  },
  {
    id: 'vhs',
    label: 'VHS',
    tag: 'LATE NIGHT',
    settings: CRT_PRESETS.find((p) => p.id === 'vhs')!.settings,
  },
  {
    id: 'playable',
    label: 'CLEAN',
    tag: 'SUBTLE',
    settings: CRT_PRESETS.find((p) => p.id === 'playable')!.settings,
  },
  {
    id: 'bypass',
    label: 'FLAT',
    tag: 'NO CRT',
    settings: CRT_PRESETS.find((p) => p.id === 'bypass')!.settings,
  },
];

function easeInOutCubic(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function detectMatchingPresetId(settings: CrtSettings, crtEnabled: boolean): string {
  if (!crtEnabled) return 'bypass';
  for (const p of ESSENTIAL_CRT_PRESETS) {
    if (
      Math.abs(p.settings.curvature - settings.curvature) < 0.025 &&
      Math.abs(p.settings.scanlineIntensity - settings.scanlineIntensity) < 0.04 &&
      Math.abs(p.settings.cornerRadius - settings.cornerRadius) < 0.025
    ) {
      return p.id;
    }
  }
  return 'custom';
}

export interface NesSettingsMenuProps {
  crtSettings: CrtSettings;
  onChangeCrtSettings: (next: CrtSettings) => void;
  crtEnabled: boolean;
  onToggleCrtEnabled: (enabled: boolean) => void;
  enableSvgBarrel: boolean;
  onToggleSvgBarrel: (enabled: boolean) => void;
  sfxEnabled: boolean;
  onToggleSfxEnabled: (enabled: boolean) => void;
  /** Optional callback to trigger the parent cabinet's phosphor wipe flash during ZAP transitions */
  onTriggerFlash?: () => void;
  onBack: () => void;
}

export function NesSettingsMenu({
  crtSettings,
  onChangeCrtSettings,
  crtEnabled,
  onToggleCrtEnabled,
  enableSvgBarrel,
  onToggleSvgBarrel,
  sfxEnabled,
  onToggleSfxEnabled,
  onTriggerFlash,
  onBack,
}: NesSettingsMenuProps) {
  const [musicEnabled, setMusicEnabled] = useState<boolean>(() => nesMusic.isEnabled());
  const [musicSteps, setMusicSteps] = useState<number>(() =>
    Math.round(nesMusic.getVolume() * 10)
  );
  const [sfxSteps, setSfxSteps] = useState<number>(() =>
    Math.round(nesSfx.getVolume() * 10)
  );
  const [musicBumpKey, setMusicBumpKey] = useState(0);
  const [sfxBumpKey, setSfxBumpKey] = useState(0);

  const [transitionStyle, setTransitionStyle] = useState<CrtTransitionStyle>('morph');
  const [activePresetId, setActivePresetId] = useState<string>(() =>
    detectMatchingPresetId(crtSettings, crtEnabled)
  );
  const [tuningState, setTuningState] = useState<{
    targetLabel: string;
    progress: number;
  } | null>(null);

  const crtSettingsRef = useRef<CrtSettings>(crtSettings);
  crtSettingsRef.current = crtSettings;
  const crtEnabledRef = useRef<boolean>(crtEnabled);
  crtEnabledRef.current = crtEnabled;
  const rafRef = useRef<number | null>(null);
  const zapTimeoutRef = useRef<number | null>(null);

  const cancelCrtAnim = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (zapTimeoutRef.current !== null) {
      window.clearTimeout(zapTimeoutRef.current);
      zapTimeoutRef.current = null;
    }
    setTuningState(null);
  }, []);

  useEffect(() => {
    return () => {
      cancelCrtAnim();
    };
  }, [cancelCrtAnim]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        nesSfx.back();
        onBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBack]);

  const handleToggleMusic = () => {
    const next = !musicEnabled;
    setMusicEnabled(next);
    nesMusic.setEnabled(next);
    if (next) {
      nesMusic.start();
    }
    nesSfx.toggle();
  };

  const handleSetMusicStep = (step: number) => {
    const clamped = Math.max(0, Math.min(10, step));
    setMusicSteps(clamped);
    setMusicBumpKey((k) => k + 1);
    if (clamped > 0 && !musicEnabled) {
      setMusicEnabled(true);
      nesMusic.setEnabled(true);
      nesMusic.start();
    }
    nesMusic.setVolume(clamped / 10);
    nesSfx.volumeStep(clamped);
  };

  const handleToggleSfx = () => {
    const next = !sfxEnabled;
    onToggleSfxEnabled(next);
    nesSfx.setEnabled(next);
  };

  const handleSetSfxStep = (step: number) => {
    const clamped = Math.max(0, Math.min(10, step));
    setSfxSteps(clamped);
    setSfxBumpKey((k) => k + 1);
    if (clamped > 0 && !sfxEnabled) {
      onToggleSfxEnabled(true);
      nesSfx.setEnabled(true);
    }
    nesSfx.setVolume(clamped / 10);
    nesSfx.volumeStep(clamped);
  };

  const handleSelectPreset = (preset: EssentialPreset) => {
    cancelCrtAnim();
    setActivePresetId(preset.id);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const fromCrt = crtEnabledRef.current
      ? crtSettingsRef.current
      : ESSENTIAL_CRT_PRESETS.find((p) => p.id === 'bypass')!.settings;
    const toCrt = preset.settings;
    const isTargetFlat = preset.id === 'bypass';

    if (prefersReducedMotion) {
      nesSfx.modeSelect();
      onToggleCrtEnabled(!isTargetFlat);
      onChangeCrtSettings({ ...toCrt });
      return;
    }

    if (transitionStyle === 'zap') {
      // Punchy retro CRT channel-zap swap with phosphor wipe flash
      nesSfx.screenTransition();
      onTriggerFlash?.();
      setTuningState({ targetLabel: `ZAP → ${preset.label}`, progress: 0.45 });
      onToggleCrtEnabled(true);
      // Brief mid-zap surge then lock onto target preset
      onChangeCrtSettings({
        ...lerpCrtSettings(fromCrt, toCrt, 0.5),
        aberration: Math.max(fromCrt.aberration, toCrt.aberration, 0.95),
      });
      zapTimeoutRef.current = window.setTimeout(() => {
        zapTimeoutRef.current = null;
        onToggleCrtEnabled(!isTargetFlat);
        onChangeCrtSettings({ ...toCrt });
        setTuningState(null);
      }, 170);
      return;
    }

    // Smooth animated CRT preset morph across all 12 optical & barrel parameters
    nesSfx.crtMorphTune();
    onToggleCrtEnabled(true);
    const durationMs = 760;
    const startTime = performance.now();

    const step = (now: number) => {
      const raw = Math.min(1, (now - startTime) / durationMs);
      const eased = easeInOutCubic(raw);
      const next = lerpCrtSettings(fromCrt, toCrt, eased);
      onChangeCrtSettings(next);
      setTuningState({ targetLabel: `MORPH → ${preset.label}`, progress: raw });

      if (raw >= 1) {
        rafRef.current = null;
        onToggleCrtEnabled(!isTargetFlat);
        onChangeCrtSettings({ ...toCrt });
        setTuningState(null);
        return;
      }
      rafRef.current = window.requestAnimationFrame(step);
    };

    rafRef.current = window.requestAnimationFrame(step);
  };

  const handleToggleBarrel = () => {
    const next = !enableSvgBarrel;
    nesSfx.toggle();
    onToggleSvgBarrel(next);
  };

  const musicDancing = musicEnabled && musicSteps > 0;

  return (
    <div className="nes-settings-root">
      {/* Compact Riveted Header Bar */}
      <div className="nes-settings-header nes-stagger" style={{ animationDelay: '0ms' }}>
        <div className="nes-settings-title-group">
          <span className="nes-settings-badge">OPTION MODE</span>
          <h2 className="nes-settings-heading">★ SYSTEM SETTINGS ★</h2>
        </div>
        <button
          type="button"
          className="nes-btn nes-btn-blue nes-settings-back-btn"
          onClick={() => {
            nesSfx.back();
            onBack();
          }}
        >
          ◀ BACK
        </button>
      </div>

      {/* 2-Column Arcade Console Grid */}
      <div className="nes-settings-grid">
        {/* LEFT PANEL: AUDIO MIXER */}
        <div
          className="nes-panel nes-settings-panel nes-stagger"
          style={{ animationDelay: '45ms' }}
        >
          <div className="nes-settings-section-bar">
            <span className="nes-settings-section-title">AUDIO MIXER</span>
            <span className={`nes-mini-eq${musicDancing ? ' is-live' : ''}`} aria-hidden="true">
              <span className="nes-mini-eq-bar" />
              <span className="nes-mini-eq-bar" />
              <span className="nes-mini-eq-bar" />
              <span className="nes-mini-eq-bar" />
            </span>
          </div>

          {/* Music Toggle */}
          <div className="nes-settings-row">
            <span className="nes-settings-label">MUSIC</span>
            <button
              type="button"
              className={`nes-toggle-chip${musicEnabled ? ' is-on' : ' is-off'}`}
              onClick={handleToggleMusic}
            >
              <span className="nes-toggle-dot" />
              <span>{musicEnabled ? 'ON' : 'OFF'}</span>
            </button>
          </div>

          {/* Music Volume Stepped Pixel Bar */}
          <div className="nes-vol-block">
            <div className="nes-vol-header">
              <span className="nes-settings-sublabel">MUSIC VOL</span>
              <span className="nes-vol-pct">
                {musicEnabled ? `${musicSteps * 10}%` : 'MUTE'}
              </span>
            </div>
            <div className="nes-vol-control">
              <button
                type="button"
                className="nes-vol-step-btn"
                aria-label="Decrease music volume"
                onClick={() => handleSetMusicStep(musicSteps - 1)}
              >
                ◀
              </button>
              <div
                key={`mv-${musicBumpKey}`}
                className={`nes-vol-cells${!musicEnabled ? ' is-muted' : ''}`}
                role="slider"
                aria-label="Music volume"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={musicSteps * 10}
              >
                {Array.from({ length: 10 }, (_, idx) => {
                  const level = idx + 1;
                  const filled = musicEnabled && level <= musicSteps;
                  const isTip = filled && level === musicSteps;
                  return (
                    <button
                      key={level}
                      type="button"
                      className={`nes-vol-cell${filled ? ' is-filled is-gold' : ''}${
                        isTip ? ' is-tip' : ''
                      }`}
                      onClick={() => handleSetMusicStep(level)}
                      aria-label={`Set music volume to ${level * 10}%`}
                    />
                  );
                })}
              </div>
              <button
                type="button"
                className="nes-vol-step-btn"
                aria-label="Increase music volume"
                onClick={() => handleSetMusicStep(musicSteps + 1)}
              >
                ▶
              </button>
            </div>
          </div>

          <div className="nes-settings-divider" />

          {/* SFX Toggle */}
          <div className="nes-settings-row">
            <span className="nes-settings-label">SOUND FX</span>
            <button
              type="button"
              className={`nes-toggle-chip${sfxEnabled ? ' is-on' : ' is-off'}`}
              onClick={handleToggleSfx}
            >
              <span className="nes-toggle-dot" />
              <span>{sfxEnabled ? 'ON' : 'OFF'}</span>
            </button>
          </div>

          {/* SFX Volume Stepped Pixel Bar */}
          <div className="nes-vol-block">
            <div className="nes-vol-header">
              <span className="nes-settings-sublabel">SFX VOL</span>
              <span className="nes-vol-pct">
                {sfxEnabled ? `${sfxSteps * 10}%` : 'MUTE'}
              </span>
            </div>
            <div className="nes-vol-control">
              <button
                type="button"
                className="nes-vol-step-btn"
                aria-label="Decrease SFX volume"
                onClick={() => handleSetSfxStep(sfxSteps - 1)}
              >
                ◀
              </button>
              <div
                key={`sv-${sfxBumpKey}`}
                className={`nes-vol-cells${!sfxEnabled ? ' is-muted' : ''}`}
                role="slider"
                aria-label="SFX volume"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={sfxSteps * 10}
              >
                {Array.from({ length: 10 }, (_, idx) => {
                  const level = idx + 1;
                  const filled = sfxEnabled && level <= sfxSteps;
                  const isTip = filled && level === sfxSteps;
                  return (
                    <button
                      key={level}
                      type="button"
                      className={`nes-vol-cell${filled ? ' is-filled is-cyan' : ''}${
                        isTip ? ' is-tip' : ''
                      }`}
                      onClick={() => handleSetSfxStep(level)}
                      aria-label={`Set SFX volume to ${level * 10}%`}
                    />
                  );
                })}
              </div>
              <button
                type="button"
                className="nes-vol-step-btn"
                aria-label="Increase SFX volume"
                onClick={() => handleSetSfxStep(sfxSteps + 1)}
              >
                ▶
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT PANEL: CRT DISPLAY & PRESET TRANSITIONS */}
        <div
          className="nes-panel nes-settings-panel nes-stagger"
          style={{ animationDelay: '90ms' }}
        >
          <div className="nes-settings-section-bar">
            <span className="nes-settings-section-title">CRT DISPLAY</span>
            <span className="nes-settings-preset-readout">
              {tuningState ? tuningState.targetLabel : activePresetId.toUpperCase()}
            </span>
          </div>

          {/* 4 Essential CRT Presets Grid */}
          <div className="nes-crt-preset-grid">
            {ESSENTIAL_CRT_PRESETS.map((preset, idx) => {
              const isSelected = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`nes-crt-preset-card nes-stagger${
                    isSelected ? ' is-selected' : ''
                  }`}
                  style={{ animationDelay: `${115 + idx * 35}ms` }}
                  onMouseEnter={() => nesSfx.hover()}
                  onClick={() => handleSelectPreset(preset)}
                >
                  <div className="nes-crt-card-top">
                    <span className="nes-crt-card-cursor">
                      {isSelected ? '▶' : '▪'}
                    </span>
                    <span className="nes-crt-card-name">{preset.label}</span>
                  </div>
                  <div className="nes-crt-card-tag">{preset.tag}</div>
                </button>
              );
            })}
          </div>

          {/* Live Stepped Pixel CRT Tuning Progress Bar (lights up during transitions!) */}
          <div className={`nes-crt-tuning-meter${tuningState ? ' is-active' : ''}`}>
            <div className="nes-crt-tuning-label">
              <span>{tuningState ? tuningState.targetLabel : 'CRT SIGNAL LOCKED'}</span>
              <span>
                {tuningState
                  ? `${Math.round(tuningState.progress * 100)}%`
                  : crtEnabled
                    ? 'OK'
                    : 'RAW'}
              </span>
            </div>
            <div className="nes-crt-tuning-cells">
              {Array.from({ length: 12 }, (_, idx) => {
                const filled = tuningState
                  ? idx < Math.ceil(tuningState.progress * 12)
                  : crtEnabled;
                return (
                  <span
                    key={idx}
                    className={`nes-crt-tuning-cell${filled ? ' is-lit' : ''}`}
                  />
                );
              })}
            </div>
          </div>

          {/* Transition Style & Barrel Warp Controls */}
          <div className="nes-settings-row" style={{ marginTop: 2 }}>
            <span className="nes-settings-sublabel">SWITCH FX</span>
            <div className="nes-seg-switch">
              <button
                type="button"
                className={`nes-seg-btn${transitionStyle === 'morph' ? ' is-active' : ''}`}
                onClick={() => {
                  nesSfx.toggle();
                  setTransitionStyle('morph');
                }}
              >
                MORPH
              </button>
              <button
                type="button"
                className={`nes-seg-btn${transitionStyle === 'zap' ? ' is-active' : ''}`}
                onClick={() => {
                  nesSfx.toggle();
                  setTransitionStyle('zap');
                }}
              >
                ZAP
              </button>
            </div>
          </div>

          <div className="nes-settings-row">
            <span className="nes-settings-sublabel">CURVED GLASS</span>
            <button
              type="button"
              className={`nes-toggle-chip${enableSvgBarrel && crtEnabled ? ' is-on' : ' is-off'}`}
              disabled={!crtEnabled}
              onClick={handleToggleBarrel}
            >
              <span className="nes-toggle-dot" />
              <span>{enableSvgBarrel && crtEnabled ? 'ON' : 'OFF'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
