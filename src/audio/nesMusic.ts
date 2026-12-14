/**
 * 1988 NES APU-style Late-Night Game-Show Chiptune Music Loop (zero external audio files).
 * Uses a triangle bass groove, gentle pulse-wave lead melody, and warm low-pass harmonic stabs
 * routed through a smooth master gain + DynamicsCompressor limiter.
 */

const MUSIC_ENABLED_KEY = 'controversy_music_enabled';
const MUSIC_VOLUME_KEY = 'controversy_music_volume';

// Midi note number -> frequency in Hz
function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// 32-step (2-bar, 16th-note) funky late-night Famicom lobby groove in D Dorian / G7 vibe (~112 BPM)
const STEP_MS = 134; // ~112 BPM 16th notes

// Triangle bassline (0 = rest)
const BASS_PATTERN: number[] = [
  50, 0, 50, 0, 53, 0, 55, 0,
  57, 0, 55, 0, 53, 0, 50, 0,
  48, 0, 48, 0, 52, 0, 55, 0,
  57, 0, 55, 0, 52, 0, 53, 0,
];

// Playful late-night talk-show / arcade lead melody (0 = rest)
const LEAD_PATTERN: number[] = [
  74, 0, 0, 77, 0, 0, 79, 0,
  81, 0, 79, 0, 77, 0, 74, 0,
  72, 0, 0, 76, 0, 0, 79, 0,
  81, 0, 79, 77, 76, 0, 0, 0,
];

// Soft off-beat chord pulse stabs (0 = rest)
const ARP_PATTERN: number[] = [
  0, 0, 65, 0, 0, 0, 69, 0,
  0, 0, 65, 0, 0, 0, 69, 0,
  0, 0, 64, 0, 0, 0, 67, 0,
  0, 0, 64, 0, 0, 0, 67, 0,
];

class NesMusicEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private enabled = true;
  private volume = 0.4;
  private playing = false;
  private timerId: number | null = null;
  private stepIdx = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        const savedEnabled = window.localStorage.getItem(MUSIC_ENABLED_KEY);
        if (savedEnabled !== null) {
          this.enabled = savedEnabled === 'true';
        }
        const savedVol = window.localStorage.getItem(MUSIC_VOLUME_KEY);
        if (savedVol !== null) {
          const parsed = Number(savedVol);
          if (!Number.isNaN(parsed)) {
            this.volume = Math.max(0, Math.min(1, parsed));
          }
        }
      } catch {
        // Ignore storage errors
      }
    }
  }

  private ensureGraph(): { ctx: AudioContext; gain: GainNode } | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      const gain = this.ctx.createGain();
      gain.gain.value = this.enabled ? this.volume * 0.42 : 0.0001;

      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -10;
      limiter.ratio.value = 10;

      gain.connect(limiter);
      limiter.connect(this.ctx.destination);
      this.masterGain = gain;
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.masterGain ? { ctx: this.ctx, gain: this.masterGain } : null;
  }

  private updateGainSmooth(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const target = this.enabled && this.playing ? Math.max(0.0001, this.volume * 0.42) : 0.0001;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(Math.max(0.0001, this.masterGain.gain.value), now);
    this.masterGain.gain.linearRampToValueAtTime(target, now + 0.06);
  }

  private scheduleStep(): void {
    if (!this.playing || !this.enabled || this.volume <= 0.001) return;
    const graph = this.ensureGraph();
    if (!graph || graph.ctx.state === 'suspended') return;
    const { ctx, gain: out } = graph;
    const now = ctx.currentTime;
    const idx = this.stepIdx % BASS_PATTERN.length;
    this.stepIdx = (this.stepIdx + 1) % BASS_PATTERN.length;

    const bassMidi = BASS_PATTERN[idx];
    if (bassMidi > 0) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToHz(bassMidi), now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.24, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(g);
      g.connect(out);
      osc.start(now);
      osc.stop(now + 0.15);
    }

    const leadMidi = LEAD_PATTERN[idx];
    if (leadMidi > 0) {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const g = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(midiToHz(leadMidi), now);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1750, now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.085, now + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
      osc.connect(filter);
      filter.connect(g);
      g.connect(out);
      osc.start(now);
      osc.stop(now + 0.18);
    }

    const arpMidi = ARP_PATTERN[idx];
    if (arpMidi > 0) {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToHz(arpMidi), now);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1400, now);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.07, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.connect(filter);
      filter.connect(g);
      g.connect(out);
      osc.start(now);
      osc.stop(now + 0.1);
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getVolume(): number {
    return this.volume;
  }

  isPlaying(): boolean {
    return this.playing && this.enabled && this.volume > 0.001;
  }

  start(): void {
    if (typeof window === 'undefined') return;
    this.playing = true;
    this.ensureGraph();
    this.updateGainSmooth();
    if (this.timerId === null) {
      this.timerId = window.setInterval(() => this.scheduleStep(), STEP_MS);
    }
  }

  stop(): void {
    this.playing = false;
    this.updateGainSmooth();
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  setEnabled(next: boolean): void {
    this.enabled = next;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(MUSIC_ENABLED_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
    }
    if (next) {
      this.ensureGraph();
      if (this.playing && this.timerId === null) {
        this.timerId = window.setInterval(() => this.scheduleStep(), STEP_MS);
      }
    }
    this.updateGainSmooth();
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(MUSIC_VOLUME_KEY, String(this.volume));
      } catch {
        // Ignore storage errors
      }
    }
    this.ensureGraph();
    this.updateGainSmooth();
  }
}

export const nesMusic = new NesMusicEngine();
