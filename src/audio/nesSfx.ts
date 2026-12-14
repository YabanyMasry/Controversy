/**
 * 1987 NES APU-inspired Web Audio Synthesizer (zero external audio files).
 * Uses square pulse, triangle bass, and filtered white noise channels for
 * instantaneous, zero-latency arcade SFX across all UI actions and timers.
 */

const STORAGE_KEY = 'controversy_sfx_enabled';
const VOLUME_STORAGE_KEY = 'controversy_sfx_volume';

class NesSfxEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private volume = 0.6;
  private lastHoverAt = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        if (saved !== null) {
          this.enabled = saved === 'true';
        }
        const savedVol = window.localStorage.getItem(VOLUME_STORAGE_KEY);
        if (savedVol !== null) {
          const parsed = Number(savedVol);
          if (!Number.isNaN(parsed)) {
            this.volume = Math.max(0, Math.min(1, parsed));
          }
        }
      } catch {
        // Ignore storage restrictions
      }

      // Automatically unlock Web Audio on the very first user gesture anywhere in the app
      const autoUnlock = () => {
        this.unlock();
        window.removeEventListener('pointerdown', autoUnlock, true);
        window.removeEventListener('keydown', autoUnlock, true);
      };
      window.addEventListener('pointerdown', autoUnlock, true);
      window.addEventListener('keydown', autoUnlock, true);
    }
  }

  /** Synchronously creates & resumes the AudioContext inside a user gesture handler */
  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(next: boolean): void {
    this.enabled = next;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(STORAGE_KEY, String(next));
      } catch {
        // Ignore storage restrictions
      }
    }
    if (next) {
      this.unlock();
      this.toggle();
    }
  }

  getVolume(): number {
    return this.volume;
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(VOLUME_STORAGE_KEY, String(this.volume));
      } catch {
        // Ignore storage restrictions
      }
    }
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playTone(
    freq: number,
    durationSec: number,
    opts: {
      type?: OscillatorType;
      gain?: number;
      delaySec?: number;
      endFreq?: number;
    } = {}
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + (opts.delaySec ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();

    osc.type = opts.type ?? 'square';
    osc.frequency.setValueAtTime(freq, now);
    if (opts.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, opts.endFreq),
        now + durationSec
      );
    }

    const peak = (opts.gain ?? 0.12) * this.volume;
    g.gain.setValueAtTime(0.0008, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0005, now + durationSec);

    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.015);
  }

  private playNoise(
    durationSec: number,
    opts: {
      gain?: number;
      delaySec?: number;
      filterFreq?: number;
      filterType?: BiquadFilterType;
    } = {}
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + (opts.delaySec ?? 0);
    const sampleRate = ctx.sampleRate;
    const frames = Math.max(64, Math.floor(sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, frames, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) {
      // Slightly stepped 8-bit LFSR-style noise feel
      if (i % 2 === 0) {
        data[i] = Math.random() * 2 - 1;
      } else {
        data[i] = data[i - 1];
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.filterType ?? 'bandpass';
    filter.frequency.setValueAtTime(opts.filterFreq ?? 1600, now);

    const g = ctx.createGain();
    const peak = (opts.gain ?? 0.14) * this.volume;
    g.gain.setValueAtTime(peak, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + durationSec);

    src.connect(filter);
    filter.connect(g);
    g.connect(ctx.destination);
    src.start(now);
  }

  /** Subtle cursor hover blip (throttled) */
  hover(): void {
    const now = performance.now();
    if (now - this.lastHoverAt < 55) return;
    this.lastHoverAt = now;
    this.playTone(880, 0.025, { type: 'square', gain: 0.045, endFreq: 1040 });
  }

  /** Crisp NES menu confirm click */
  click(): void {
    this.playTone(660, 0.04, { type: 'square', gain: 0.09 });
    this.playTone(990, 0.055, { type: 'square', gain: 0.085, delaySec: 0.032 });
  }

  /** Descending cancel / back chirp */
  back(): void {
    this.playTone(520, 0.045, { type: 'square', gain: 0.085 });
    this.playTone(330, 0.07, { type: 'square', gain: 0.085, delaySec: 0.04 });
  }

  /** Tactile switch / topic flip */
  toggle(): void {
    this.playTone(740, 0.032, { type: 'triangle', gain: 0.14, endFreq: 1120 });
  }

  /** Pitch-scaled musical blip for stepped 0..10 volume bars */
  volumeStep(level: number): void {
    const clamped = Math.max(0, Math.min(10, Math.round(level)));
    const freq = 330 * Math.pow(2, clamped / 12);
    this.playTone(freq, 0.055, { type: 'square', gain: 0.085 });
  }

  /** Subtle analog CRT degauss / tuning shimmer for smooth preset morphs */
  crtMorphTune(): void {
    this.playTone(220, 0.24, { type: 'sine', gain: 0.08, endFreq: 440 });
    this.playTone(660, 0.14, { type: 'triangle', gain: 0.06, delaySec: 0.08, endFreq: 880 });
  }

  /** Mode cartridge slot select */
  modeSelect(): void {
    this.playTone(523.25, 0.045, { type: 'square', gain: 0.09 });
    this.playTone(783.99, 0.065, { type: 'square', gain: 0.09, delaySec: 0.04 });
  }

  /** Brief CRT screen-to-screen channel wipe swoosh */
  screenTransition(): void {
    this.playNoise(0.09, { gain: 0.12, filterFreq: 1900 });
    this.playTone(260, 0.08, { type: 'triangle', gain: 0.11, endFreq: 520 });
  }

  /** Match start 4-note NES stage intro fanfare */
  matchStart(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this.playTone(f, i === 3 ? 0.22 : 0.075, {
        type: 'square',
        gain: 0.1,
        delaySec: i * 0.068,
      });
    });
    this.playTone(130.81, 0.24, { type: 'triangle', gain: 0.18, delaySec: 0.2 });
  }

  /** Clean subtle second tick */
  timerTick(): void {
    this.playTone(1180, 0.022, { type: 'triangle', gain: 0.06, endFreq: 820 });
  }

  /** Urgent low-time double beep (Mario Hurry Up feel) */
  timerUrgent(): void {
    this.playTone(1320, 0.045, { type: 'square', gain: 0.1 });
    this.playTone(1760, 0.055, { type: 'square', gain: 0.1, delaySec: 0.055 });
  }

  /** Time expired arcade buzzer */
  timerExpire(): void {
    this.playTone(146.83, 0.24, { type: 'sawtooth', gain: 0.13, endFreq: 110 });
    this.playTone(155.56, 0.24, { type: 'square', gain: 0.08, endFreq: 116 });
    this.playNoise(0.12, { gain: 0.1, filterFreq: 700 });
  }

  /** 15s Curveball Grace Shield drops -> Curveball Armed! */
  shieldDrop(): void {
    this.playTone(880, 0.06, { type: 'square', gain: 0.09, endFreq: 440 });
    this.playTone(587.33, 0.07, { type: 'square', gain: 0.1, delaySec: 0.06 });
    this.playTone(1174.66, 0.16, { type: 'square', gain: 0.11, delaySec: 0.12 });
  }

  /** AGREE vote chime */
  voteAgree(): void {
    this.playTone(587.33, 0.05, { type: 'square', gain: 0.1 });
    this.playTone(880, 0.11, { type: 'square', gain: 0.1, delaySec: 0.045 });
  }

  /** DISAGREE vote punch */
  voteDisagree(): void {
    this.playTone(329.63, 0.06, { type: 'square', gain: 0.11, endFreq: 220 });
    this.playTone(164.81, 0.11, { type: 'triangle', gain: 0.2, delaySec: 0.04 });
  }

  /** Boss-style CURVEBALL incoming siren + impact thud! */
  curveballAlarm(): void {
    // Sub bass impact hit
    this.playTone(130, 0.28, { type: 'triangle', gain: 0.28, endFreq: 38 });
    this.playNoise(0.16, { gain: 0.18, filterFreq: 950 });
    // 3-pulse NES warning siren
    [0, 0.12, 0.24].forEach((d) => {
      this.playTone(987.77, 0.09, {
        type: 'square',
        gain: 0.12,
        delaySec: d,
        endFreq: 622.25,
      });
    });
  }

  /** Mulligan retry "uh-oh" descending slide */
  mulligan(): void {
    const notes = [440, 415.3, 392, 349.23];
    notes.forEach((f, i) => {
      this.playTone(f, i === 3 ? 0.18 : 0.065, {
        type: 'square',
        gain: 0.095,
        delaySec: i * 0.065,
      });
    });
  }

  /** Classic NES coin pickup / flip score reveal */
  flipReveal(): void {
    this.playTone(987.77, 0.065, { type: 'square', gain: 0.11 });
    this.playTone(1318.51, 0.24, { type: 'square', gain: 0.11, delaySec: 0.065 });
  }

  /** Game Over / Winner Stage Clear fanfare */
  victoryFanfare(): void {
    const melody = [
      { f: 392.0, d: 0.08, t: 0.0 },
      { f: 523.25, d: 0.08, t: 0.085 },
      { f: 659.25, d: 0.08, t: 0.17 },
      { f: 783.99, d: 0.14, t: 0.255 },
      { f: 659.25, d: 0.09, t: 0.41 },
      { f: 783.99, d: 0.34, t: 0.51 },
    ];
    melody.forEach((n) => {
      this.playTone(n.f, n.d, { type: 'square', gain: 0.1, delaySec: n.t });
    });
    this.playTone(130.81, 0.22, { type: 'triangle', gain: 0.18, delaySec: 0.255 });
    this.playTone(196.0, 0.36, { type: 'triangle', gain: 0.2, delaySec: 0.51 });
  }
}

export const nesSfx = new NesSfxEngine();
