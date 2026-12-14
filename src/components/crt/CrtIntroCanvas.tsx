import { useEffect, useRef, useState } from 'react';
import {
  CRT_FRAGMENT_SHADER,
  CRT_PRESETS,
  CRT_VERTEX_SHADER,
  EXTREME_CRT_SETTINGS,
  lerpCrtSettings,
  type CrtSettings,
} from './crtShader';
import {
  formatHiScore,
  loadPlayerProfile,
  type PlayerProfile,
} from '../../storage/playerProfile';

export type IntroConceptId = 'master' | 'remote';

interface CrtIntroCanvasProps {
  concept: IntroConceptId;
  replayKey: number;
  /** Optional starting offset in seconds (e.g. jump straight to the Boot Logo splash) */
  startOffsetSec?: number;
  remoteChannel: number;
  remotePowered: boolean;
  soundEnabled: boolean;
  /** Render edge-to-edge 100vw x 100vh with no outer TV bezel box */
  fullscreen?: boolean;
  /**
   * When true, CrtIntroCanvas is mounted INSIDE a parent <CrtDomWrapper> so both the intro
   * and the live game share the exact same barrel distortion warp with zero tube-swap jump.
   */
  embedInDomCrt?: boolean;
  /** Keep the rich WebGL Intro CRT filter (bloom, RGB separation, scanlines, phosphor mask, grain, vignette) active when embedded */
  useIntroWebglFilter?: boolean;
  /** Optional custom CRT filter override from the CRT Controls popup */
  overrideCrtSettings?: CrtSettings | null;
  /** When true, holds on the retro OFF AIR color-bar standby screen until user clicks to power on (unlocks Web Audio!) */
  standby?: boolean;
  /** Fired when user clicks the OFF AIR standby screen to power on the TV */
  onStandbyPowerOn?: () => void;
  /** Fired right before the Boot Logo ends so the parent can cross-morph directly into the Start Screen with zero black gap */
  onSeamlessBootMorphStart?: () => void;
  /** Notifies parent when intro transitions from TV channels to the Boot Logo so shared CRT settings match */
  onIntroActChange?: (act: 'tv' | 'boot') => void;
  /** Fired right after the Boot Logo black sync pause so a live Start Screen can smoothly take over */
  onBootComplete?: () => void;
  onPhaseChange?: (info: {
    channelLabel: string;
    isLockedOnTitle: boolean;
    progressLabel: string;
  }) => void;
  onStartGame?: () => void;
}

const INTERNAL_WIDTH = 960;
const INTERNAL_HEIGHT = 540;

const NES_ARCADE_SETTINGS = CRT_PRESETS.find((p) => p.id === 'nes-arcade')!.settings;
const PLAYABLE_SETTINGS = CRT_PRESETS.find((p) => p.id === 'playable')!.settings;
const EDITORIAL_SETTINGS = CRT_PRESETS.find((p) => p.id === 'editorial')!.settings;
const VHS_SETTINGS = CRT_PRESETS.find((p) => p.id === 'vhs')!.settings;

function easeOutCubic(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return 1 - Math.pow(1 - c, 3);
}

function easeInOutCubic(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

// Lightweight Web Audio synth for CRT channel zap static + drumroll clicks + 8-bit coin/start chime
class RetroAudioSynth {
  private ctx: AudioContext | null = null;
  private outNode: AudioNode | null = null;
  private unlocked = false;

  constructor() {
    if (typeof window !== 'undefined') {
      const autoUnlock = () => {
        this.unlock();
        window.removeEventListener('pointerdown', autoUnlock, true);
        window.removeEventListener('keydown', autoUnlock, true);
      };
      window.addEventListener('pointerdown', autoUnlock, true);
      window.addEventListener('keydown', autoUnlock, true);
    }
  }

  private initGraph(ctx: AudioContext): AudioNode {
    // Master safety limiter + balanced gain so sounds never clip or duck system audio
    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.65;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    masterGain.connect(limiter);
    limiter.connect(ctx.destination);
    this.outNode = masterGain;
    return masterGain;
  }

  /** Synchronously creates & resumes AudioContext inside a user gesture so frame-0 SFX always play */
  unlock(): void {
    if (typeof window === 'undefined') return;
    this.unlocked = true;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.initGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private ensureContext(): { ctx: AudioContext; out: AudioNode } | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.initGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
      // Do not pile up stale oscillators before a user gesture has unlocked Web Audio
      if (!this.unlocked) return null;
    }
    const out = this.outNode ?? this.initGraph(this.ctx);
    return { ctx: this.ctx, out };
  }

  playPowerSwitchClick() {
    this.unlock();
    const audio = this.ensureContext();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;
    // Tactile CRT plastic power button clunk
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.055);
    g.gain.setValueAtTime(0.2, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.065);
  }

  playZap(durationSec = 0.12, pitchBoost = 1) {
    const audio = this.ensureContext();
    if (!audio) return;
    const { ctx, out } = audio;

    const now = ctx.currentTime;
    const sampleRate = ctx.sampleRate;
    const clampedDur = Math.max(0.025, durationSec);
    const frameCount = Math.floor(sampleRate * clampedDur);
    const buffer = ctx.createBuffer(1, frameCount, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frameCount; i++) {
      const env = Math.sin((i / frameCount) * Math.PI);
      data[i] = (Math.random() * 2 - 1) * env * 0.22;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1200 * pitchBoost, now);
    filter.Q.setValueAtTime(0.85, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + clampedDur);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    noise.start(now);

    // Crisp tuner / drumstick tick
    const osc = ctx.createOscillator();
    const clickGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(180 * pitchBoost, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.03);
    clickGain.gain.setValueAtTime(0.16, now);
    clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
    osc.connect(clickGain);
    clickGain.connect(out);
    osc.start(now);
    osc.stop(now + 0.034);
  }

  playSceBootChime() {
    const audio = this.ensureContext();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;

    // Warm PlayStation-inspired lush resonant synth swell (D2 + A2 + D3 + F#3 + A3 + C#4)
    const freqs = [73.42, 146.83, 220.0, 293.66, 369.99, 554.37];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = idx < 2 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      // Slight pitch drift for lush analog chorus shimmer
      osc.detune.setValueAtTime((idx % 2 === 0 ? 1 : -1) * (4 + idx * 1.5), now);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(420, now);
      filter.frequency.exponentialRampToValueAtTime(2400, now + 0.9);
      filter.frequency.exponentialRampToValueAtTime(900, now + 3.0);

      gain.gain.setValueAtTime(0.0005, now);
      gain.gain.linearRampToValueAtTime(idx < 2 ? 0.05 : 0.035, now + 0.45);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 3.1);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(out);
      osc.start(now);
      osc.stop(now + 3.15);
    });
  }

  playNesStartLock() {
    const audio = this.ensureContext();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;

    // Clean, warm low bass thump (balanced, non-clipping)
    const bass = ctx.createOscillator();
    const bassGain = ctx.createGain();
    bass.type = 'sine';
    bass.frequency.setValueAtTime(120, now);
    bass.frequency.exponentialRampToValueAtTime(44, now + 0.24);
    bassGain.gain.setValueAtTime(0.16, now);
    bassGain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    bass.connect(bassGain);
    bassGain.connect(out);
    bass.start(now);
    bass.stop(now + 0.3);

    // Classic 8-bit square-wave startup arpeggio (C5 -> E5 -> G5 -> C6)
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'square';
      const t0 = now + 0.05 + i * 0.065;
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.065, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.17);
      osc.connect(g);
      g.connect(out);
      osc.start(t0);
      osc.stop(t0 + 0.18);
    });
  }

  playPowerOn() {
    const audio = this.ensureContext();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(4200, now);
    osc.frequency.exponentialRampToValueAtTime(9800, now + 0.38);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.035, now + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.45);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.46);
  }

  /** Crisp analog CRT deflection collapse zip into the center horizontal beam */
  playTubeCollapseZip() {
    const audio = this.ensureContext();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1600, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.24);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.28);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.3);
  }
}

const retroAudio = new RetroAudioSynth();

/** Call synchronously inside a click/keydown handler to unlock Intro Web Audio before frame 0 */
export function unlockIntroAudio(): void {
  retroAudio.unlock();
}

export function playIntroPowerClick(): void {
  retroAudio.playPowerSwitchClick();
}

export function playIntroCollapseZip(): void {
  retroAudio.playTubeCollapseZip();
}

export function playIntroStartLock(): void {
  retroAudio.playNesStartLock();
}

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(shader) ?? 'Shader compile failed';
    gl.deleteShader(shader);
    throw new Error(err);
  }
  return shader;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 3
) {
  const words = text.split(' ');
  let line = '';
  let drawn = 0;
  for (let i = 0; i < words.length; i++) {
    const test = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y + drawn * lineHeight);
      drawn++;
      line = words[i];
      if (drawn >= maxLines - 1) {
        const rest = [line, ...words.slice(i + 1)].join(' ');
        ctx.fillText(rest, x, y + drawn * lineHeight);
        return;
      }
    } else {
      line = test;
    }
  }
  if (line) {
    ctx.fillText(line, x, y + drawn * lineHeight);
  }
}

function drawOsd(
  ctx: CanvasRenderingContext2D,
  channelText: string,
  subText: string,
  opacity = 1
) {
  if (opacity <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.font = '800 30px monospace';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#052e16';
  ctx.fillText(channelText, INTERNAL_WIDTH - 42, 62);
  ctx.fillStyle = '#4ade80';
  ctx.fillText(channelText, INTERNAL_WIDTH - 44, 60);

  if (subText) {
    ctx.font = '700 14px monospace';
    ctx.fillStyle = '#86efac';
    ctx.fillText(subText, INTERNAL_WIDTH - 44, 84);
  }
  ctx.textAlign = 'left';
  ctx.restore();
}

// ==========================================
// ACT 1: 6 PARODY LATE-NIGHT CHANNELS
// ==========================================

function drawWeatherChannel(ctx: CanvasRenderingContext2D, t: number) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;
  ctx.fillStyle = '#0c1f3f';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(96, 165, 250, 0.25)';
  ctx.lineWidth = 1.5;
  for (let x = 0; x < w; x += 60) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y < h; y += 60) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const cx = w * 0.72 + Math.sin(t * 2.2) * 20;
  const cy = h * 0.52;
  const rad = ctx.createRadialGradient(cx, cy, 18, cx, cy, 180);
  rad.addColorStop(0, 'rgba(239, 68, 68, 0.92)');
  rad.addColorStop(0.45, 'rgba(250, 204, 21, 0.72)');
  rad.addColorStop(0.8, 'rgba(34, 197, 94, 0.45)');
  rad.addColorStop(1, 'rgba(34, 197, 94, 0)');
  ctx.fillStyle = rad;
  ctx.beginPath();
  ctx.arc(cx, cy, 180, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 0, w, 68);
  ctx.fillStyle = '#fef08a';
  ctx.font = '800 28px "Segoe UI", sans-serif';
  ctx.fillText('LOCAL WEATHER 24', 44, 44);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 48px "Segoe UI", sans-serif';
  ctx.fillText('99% CHANCE OF', 48, 215);
  ctx.fillStyle = '#facc15';
  ctx.fillText('TERRIBLE TAKES', 48, 272);

  ctx.fillStyle = '#bfdbfe';
  ctx.font = '700 20px monospace';
  ctx.fillText('ADVISORY: HEATED GROUP CHATS EXPECTED', 48, 326);

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, h - 54, w, 54);
  ctx.fillStyle = '#facc15';
  ctx.font = '700 18px monospace';
  const offset = (t * 150) % 900;
  ctx.fillText(
    'STORM WATCH: CEREAL IS SOUP • PINEAPPLE ON PIZZA • TIPPING DEBATE • AUDIOBOOKS • ',
    48 - offset * 0.35,
    h - 20
  );
}

function drawInfomercialChannel(ctx: CanvasRenderingContext2D, t: number) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;
  ctx.fillStyle = '#7f1d1d';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#991b1b';
  for (let i = -h; i < w + h; i += 80) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 40, 0);
    ctx.lineTo(i + 40 - h * 0.5, h);
    ctx.lineTo(i - h * 0.5, h);
    ctx.closePath();
    ctx.fill();
  }

  ctx.save();
  ctx.translate(w - 175, 160);
  ctx.rotate(t * 0.7);
  ctx.fillStyle = '#facc15';
  ctx.beginPath();
  const spikes = 14;
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? 105 : 78;
    const a = (i * Math.PI) / spikes;
    if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = '#18181b';
  ctx.font = '900 24px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ACT NOW!', w - 175, 155);
  ctx.font = '800 18px monospace';
  ctx.fillText('$0.00', w - 175, 184);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#fef08a';
  ctx.font = '900 44px "Segoe UI", sans-serif';
  ctx.fillText('TIRED OF POLITE', 52, 190);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('SMALL TALK?!', 52, 246);

  ctx.fillStyle = '#18181b';
  ctx.fillRect(52, 290, 590, 74);
  ctx.fillStyle = '#4ade80';
  ctx.font = '800 32px monospace';
  ctx.fillText('CALL 1-800-HOT-TAKE', 74, 338);

  ctx.fillStyle = '#fecaca';
  ctx.font = '600 16px monospace';
  ctx.fillText('OPERATORS ARE STANDING BY TO DISAGREE WITH YOU', 52, 412);
}

function drawTestBarsChannel(ctx: CanvasRenderingContext2D) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;
  const bars = ['#e5e5e5', '#e5e500', '#00e5e5', '#00d400', '#d400d4', '#e50000', '#0000e5'];
  const bw = w / bars.length;
  bars.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(i * bw, 0, Math.ceil(bw), h * 0.72);
  });
  ctx.fillStyle = '#111111';
  ctx.fillRect(0, h * 0.72, w, h * 0.28);

  ctx.fillStyle = '#09090b';
  ctx.fillRect(w / 2 - 220, h / 2 - 44, 440, 88);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.strokeRect(w / 2 - 220, h / 2 - 44, 440, 88);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 30px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('STAND BY // SIGNAL LOST', w / 2, h / 2 + 10);
  ctx.textAlign = 'left';
}

/**
 * Realistic powered-off dark CRT television glass with ambient room reflection,
 * tiny glowing standby LED, and a minimal "CLICK TO START" prompt at the bottom of the tube.
 */
function drawPoweredOffTvScreen(
  ctx: CanvasRenderingContext2D,
  t: number,
  fullW = INTERNAL_WIDTH,
  fullH = INTERNAL_HEIGHT
) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;
  const ox = (fullW - w) / 2;
  const oy = (fullH - h) / 2;

  // Deep unpowered convex CRT glass (slightly lighter charcoal-slate phosphor tint in the dome center)
  const glassGrad = ctx.createRadialGradient(
    fullW * 0.48,
    fullH * 0.44,
    24,
    fullW * 0.5,
    fullH * 0.5,
    Math.max(fullW, fullH) * 0.62
  );
  glassGrad.addColorStop(0, '#181c24');
  glassGrad.addColorStop(0.55, '#0d1016');
  glassGrad.addColorStop(1, '#050609');
  ctx.fillStyle = glassGrad;
  ctx.fillRect(0, 0, fullW, fullH);

  // Subtle curved ambient room-window reflection sheen across the upper-left unlit glass
  ctx.save();
  ctx.translate(fullW * 0.3, fullH * 0.24);
  ctx.rotate(-0.22);
  const sheenGrad = ctx.createRadialGradient(0, 0, 12, 0, 0, Math.max(fullW, fullH) * 0.34);
  sheenGrad.addColorStop(0, 'rgba(205, 224, 255, 0.065)');
  sheenGrad.addColorStop(0.55, 'rgba(180, 205, 245, 0.02)');
  sheenGrad.addColorStop(1, 'rgba(180, 205, 245, 0)');
  ctx.fillStyle = sheenGrad;
  ctx.scale(1.6, 0.72);
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(fullW, fullH) * 0.34, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Position the minimal "CLICK TO START" prompt cleanly at the bottom of the CRT safe area
  ctx.save();
  ctx.translate(ox, oy);

  const pulse = 0.62 + 0.38 * Math.sin(t * 2.8);
  const ledGlow = 0.65 + 0.35 * Math.sin(t * 1.9);
  const promptY = h - 76;

  // Tiny authentic red CRT standby power LED centered above/left of the prompt
  const ledX = w / 2 - 148;
  const ledY = promptY - 5;

  const halo = ctx.createRadialGradient(ledX, ledY, 1, ledX, ledY, 14);
  halo.addColorStop(0, `rgba(239, 68, 68, ${(0.75 * ledGlow).toFixed(3)})`);
  halo.addColorStop(1, 'rgba(239, 68, 68, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(ledX, ledY, 14, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = `rgba(255, 92, 92, ${(0.8 + 0.2 * ledGlow).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(ledX, ledY, 3.6, 0, Math.PI * 2);
  ctx.fill();

  // Crisp glowing "CLICK TO START" label at the bottom of the dark glass
  ctx.textAlign = 'center';
  ctx.fillStyle = `rgba(235, 244, 255, ${pulse.toFixed(3)})`;
  ctx.font = '700 15px "Press Start 2P", monospace';
  ctx.fillText('CLICK TO START', w / 2 + 12, promptY);

  ctx.fillStyle = `rgba(148, 163, 184, ${(0.48 * pulse + 0.2).toFixed(3)})`;
  ctx.font = '700 9px "Press Start 2P", monospace';
  ctx.fillText('POWER ON CRT  •  PRESS ANY KEY OR CLICK', w / 2, promptY + 24);

  ctx.textAlign = 'left';
  ctx.restore();
}

function drawMidnightChefChannel(ctx: CanvasRenderingContext2D, t: number) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;

  ctx.fillStyle = '#291d14';
  ctx.fillRect(0, 0, w, h);

  const tile = 28;
  for (let x = 0; x < w; x += tile) {
    ctx.fillStyle = (x / tile) % 2 === 0 ? '#b45309' : '#fef3c7';
    ctx.fillRect(x, 0, tile, 18);
    ctx.fillRect(x, h - 18, tile, 18);
  }

  const px = w - 210;
  const py = 260;
  ctx.fillStyle = '#d97706';
  ctx.beginPath();
  ctx.arc(px, py, 124, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#dc2626';
  ctx.beginPath();
  ctx.arc(px, py, 104, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fde047';
  ctx.beginPath();
  ctx.arc(px, py, 94, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(t * 0.5);
  ctx.fillStyle = '#facc15';
  ctx.strokeStyle = '#a16207';
  ctx.lineWidth = 2;
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI * 2) / 6;
    const rx = Math.cos(a) * 52;
    const ry = Math.sin(a) * 52;
    ctx.fillRect(rx - 14, ry - 10, 28, 20);
    ctx.strokeRect(rx - 14, ry - 10, 28, 20);
  }
  ctx.restore();

  ctx.fillStyle = '#f59e0b';
  ctx.font = '800 20px monospace';
  ctx.fillText('MIDNIGHT COOKING NETWORK', 52, 86);

  ctx.fillStyle = '#fffbeb';
  ctx.font = '900 46px "Segoe UI", sans-serif';
  ctx.fillText("CHEF'S SPECIAL:", 52, 188);
  ctx.fillStyle = '#fde047';
  ctx.fillText('PINEAPPLE PIZZA', 52, 246);

  ctx.fillStyle = '#fed7aa';
  ctx.font = '700 20px monospace';
  ctx.fillText('“IF YOU HATE IT, GROW UP.” — CHEF MARCO', 52, 312);

  ctx.fillStyle = '#78350f';
  ctx.fillRect(52, 378, 540, 62);
  ctx.strokeStyle = '#fde047';
  ctx.lineWidth = 2;
  ctx.strokeRect(52, 378, 540, 62);
  ctx.fillStyle = '#fffbeb';
  ctx.font = '800 22px monospace';
  ctx.fillText('UP NEXT: PUTTING ICE IN RED WINE', 72, 417);
}

function drawPsychicHotlineChannel(ctx: CanvasRenderingContext2D, t: number) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;

  const bg = ctx.createRadialGradient(w / 2, h / 2, 40, w / 2, h / 2, 520);
  bg.addColorStop(0, '#3b0764');
  bg.addColorStop(1, '#0f071f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 24; i++) {
    const sx = ((i * 197) % (w - 80)) + 40;
    const sy = ((i * 131) % (h - 80)) + 40;
    const tw = 0.4 + 0.6 * Math.abs(Math.sin(t * 3 + i));
    ctx.fillStyle = `rgba(254, 240, 138, ${tw.toFixed(2)})`;
    ctx.fillRect(sx, sy, 4, 4);
  }

  const cx = w - 205;
  const cy = 248;
  const glow = ctx.createRadialGradient(cx - 24, cy - 28, 12, cx, cy, 118);
  glow.addColorStop(0, '#f5d0fe');
  glow.addColorStop(0.5, '#a855f7');
  glow.addColorStop(1, '#3b0764');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, 110, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = '#e879f9';
  ctx.font = '800 19px monospace';
  ctx.fillText('2:00 AM PSYCHIC DEBATE HOTLINE', 52, 86);

  ctx.fillStyle = '#fef08a';
  ctx.font = '900 44px "Segoe UI", sans-serif';
  ctx.fillText('I SEE YOUR FUTURE...', 52, 198);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('ZERO MINDS CHANGED', 52, 256);

  ctx.fillStyle = '#d8b4fe';
  ctx.font = '700 20px monospace';
  ctx.fillText('$3.99/MIN • MUST BE 18+ TO ARGUE ONLINE', 52, 326);

  ctx.fillStyle = '#facc15';
  ctx.fillRect(52, 384, 520, 56);
  ctx.fillStyle = '#1e1b4b';
  ctx.font = '900 24px monospace';
  ctx.fillText('CALL NOW: 1-900-BAD-OPINION', 72, 420);
}

function drawPublicAccessDebate(ctx: CanvasRenderingContext2D, t: number) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;
  ctx.fillStyle = '#141118';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#1f2937';
  ctx.fillRect(48, 86, 412, 280);
  ctx.fillStyle = '#2b1a24';
  ctx.fillRect(500, 86, 412, 280);

  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 2;
  ctx.strokeRect(48, 86, 412, 280);
  ctx.strokeRect(500, 86, 412, 280);

  for (let i = 0; i < 16; i++) {
    const hL = 20 + Math.abs(Math.sin(t * 9 + i * 0.6)) * 90;
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(76 + i * 22, 226 - hL / 2, 14, hL);

    const hR = 20 + Math.abs(Math.cos(t * 11 + i * 0.5)) * 105;
    ctx.fillStyle = '#f97316';
    ctx.fillRect(528 + i * 22, 226 - hR / 2, 14, hR);
  }

  ctx.fillStyle = '#dc2626';
  ctx.fillRect(48, 396, w - 96, 82);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 36px "Segoe UI", sans-serif';
  ctx.fillText('BREAKING: "IS CEREAL A SOUP?!"', 74, 449);
}

// ==========================================
// ACT 2: 8 BESPOKE PARODY LATE-NIGHT CHANNEL TEMPLATES FOR HOT TAKES!
// (Extended 22-channel accelerating drumroll!)
// ==========================================

type ParodyFormat =
  | 'court'
  | 'teleshop'
  | 'sports'
  | 'radar'
  | 'talkshow'
  | 'teletext'
  | 'infomercial'
  | 'conspiracy';

interface ParodyTakeChannel {
  ch: string;
  show: string;
  format: ParodyFormat;
  take: string;
  chyron: string;
  extra: string;
}

const PARODY_HOT_TAKE_CHANNELS: ParodyTakeChannel[] = [
  {
    ch: 'CH 26',
    show: 'NIGHT COURT TV',
    format: 'court',
    take: 'Abolish tipping culture completely!',
    chyron: 'VERDICT: EVEN IF MENU PRICES JUMP 25%',
    extra: 'CASE #404',
  },
  {
    ch: 'CH 29',
    show: 'HOME ARGUMENT SHOP',
    format: 'teleshop',
    take: 'Audiobooks do not count as reading.',
    chyron: 'ORDER NOW — FREE SHIPPING ON HOT TAKES',
    extra: '$0.00',
  },
  {
    ch: 'CH 32',
    show: 'LATE NIGHT TALK',
    format: 'talkshow',
    take: 'Ghosting after 2 dates is totally fine.',
    chyron: 'STUDIO AUDIENCE BOOING LOUDLY',
    extra: 'LIVE NYC',
  },
  {
    ch: 'CH 35',
    show: 'ESPN-9 MIDNIGHT',
    format: 'sports',
    take: 'Dogs are overrated compared to cats.',
    chyron: 'LIVE POLL: 81% DISAGREE — OVERTIME!',
    extra: 'DOG 19 - CAT 81',
  },
  {
    ch: 'CH 38',
    show: 'DOPPLER FLIGHT 9',
    format: 'radar',
    take: 'Reclining on economy flights should be banned.',
    chyron: 'SEVERE TURBULENCE IN ROW 24B',
    extra: 'ALERT LVL 5',
  },
  {
    ch: 'CH 41',
    show: 'CEEFAX P.404',
    format: 'teletext',
    take: 'Spoilers never ruin a good story.',
    chyron: 'IF A TWIST IS ALL IT HAS, IT WAS BAD',
    extra: 'P.404 LIVE',
  },
  {
    ch: 'CH 44',
    show: '1-800-WORK-HOT',
    format: 'infomercial',
    take: 'Remote work made us worse at our jobs.',
    chyron: 'OPERATORS STANDING BY IN PAJAMAS',
    extra: 'CALL NOW!',
  },
  {
    ch: 'CH 47',
    show: '2AM ALIEN ACCESS',
    format: 'conspiracy',
    take: 'AI art will match human art.',
    chyron: 'CLASSIFIED SIGNAL FROM SECTOR 7G',
    extra: 'TRUTH FILE',
  },
  {
    ch: 'CH 50',
    show: 'CULINARY COURT',
    format: 'court',
    take: 'Fine dining is overpriced performance art.',
    chyron: 'DEFENDANT SERVED FOAM ON A ROCK',
    extra: 'CASE #881',
  },
  {
    ch: 'CH 53',
    show: 'CAMPUS SHOP TV',
    format: 'teleshop',
    take: 'Most college degrees are a signaling scam.',
    chyron: '4 EASY PAYMENTS OF $45,000!',
    extra: 'SOLD OUT',
  },
  {
    ch: 'CH 56',
    show: 'MIDNIGHT BOX OFFICE',
    format: 'talkshow',
    take: 'Adult superhero fans have stunted taste.',
    chyron: 'COMIC BOOK TWITTER MELTING DOWN',
    extra: 'MONOLOGUE',
  },
  {
    ch: 'CH 59',
    show: 'AM SPORTS DESK',
    format: 'sports',
    take: 'Morning people are not more productive.',
    chyron: 'NIGHT OWLS TAKE THE LEAD IN Q4',
    extra: 'OWL 99 - AM 12',
  },
  {
    ch: 'CH 62',
    show: 'STORM TRACKER 8',
    format: 'radar',
    take: 'Pineapple belongs on pizza.',
    chyron: 'CATEGORY 5 CULINARY EMERGENCY',
    extra: 'RED ALERT',
  },
  {
    ch: 'CH 66',
    show: 'TELETEXT P.808',
    format: 'teletext',
    take: 'Social media did more good than harm.',
    chyron: 'DISAGREE 89% • SERVER OVERHEATING',
    extra: 'P.808 POLL',
  },
  {
    ch: 'CH 70',
    show: '1-900-SOUP-NOW',
    format: 'infomercial',
    take: 'Cereal is legally a cold soup.',
    chyron: 'BOWL + LIQUID + SPOON = SOUP!',
    extra: 'FACT!!',
  },
  {
    ch: 'CH 74',
    show: 'UFO TRUTH LINE',
    format: 'conspiracy',
    take: 'Hot dogs are obviously tacos.',
    chyron: 'THE CUBE RULE CANNOT BE SILENCED',
    extra: 'TOP SECRET',
  },
  {
    ch: 'CH 78',
    show: 'JUDGE HOT-TAKE',
    format: 'court',
    take: 'Die Hard is not a Christmas movie.',
    chyron: 'COURTROOM ERUPTS INTO CHAOS',
    extra: 'CONTEMPT!',
  },
  {
    ch: 'CH 82',
    show: 'SPORTS BLITZ 24',
    format: 'sports',
    take: 'Chess is not a real sport.',
    chyron: 'GRANDMASTERS STORM THE DESK',
    extra: 'BLITZ 0:03',
  },
  {
    ch: 'CH 86',
    show: '2AM SHOPPING',
    format: 'teleshop',
    take: 'Cold pizza is better than hot pizza.',
    chyron: 'LIMITED TIME — DO NOT MICROWAVE',
    extra: 'HOT DEAL',
  },
  {
    ch: 'CH 91',
    show: 'LATE NIGHT LIVE',
    format: 'talkshow',
    take: 'Texting is always better than calling.',
    chyron: 'NOBODY ANSWERS THE PHONE ANYMORE',
    extra: 'APPLAUSE',
  },
  {
    ch: 'CH 95',
    show: 'CEEFAX OVERLOAD',
    format: 'teletext',
    take: 'Water is not actually wet.',
    chyron: 'SYSTEM OVERLOAD • SIGNAL SPIKE',
    extra: 'ERR 999',
  },
  {
    ch: 'CH 99',
    show: 'SIGNAL LOCK',
    format: 'conspiracy',
    take: 'CAN YOU FLIP THE ROOM?!',
    chyron: 'LOCKING CHANNEL 02...',
    extra: 'READY?',
  },
];

function drawParodyTakeChannel(
  ctx: CanvasRenderingContext2D,
  item: ParodyTakeChannel,
  t: number
) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;

  switch (item.format) {
    case 'court': {
      // Wood-paneled 80s Night Court courtroom!
      ctx.fillStyle = '#2d1a0f';
      ctx.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 64) {
        ctx.fillStyle = x % 128 === 0 ? 'rgba(0,0,0,0.22)' : 'rgba(255,200,120,0.05)';
        ctx.fillRect(x, 0, 62, h);
      }
      // Gold courtroom banner
      ctx.fillStyle = '#78350f';
      ctx.fillRect(0, 0, w, 66);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(0, 64, w, 4);
      ctx.font = '900 28px Georgia, serif';
      ctx.fillText(`⚖ ${item.show}`, 42, 44);
      ctx.font = '800 18px monospace';
      ctx.fillText(item.extra, 420, 42);

      // Stylized Gavel silhouette on right
      ctx.save();
      ctx.translate(w - 155, 210);
      ctx.rotate(-0.45 + Math.sin(t * 18) * 0.14);
      ctx.fillStyle = '#b45309';
      ctx.fillRect(-10, 0, 20, 120);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(-52, -26, 104, 42);
      ctx.strokeStyle = '#fef3c7';
      ctx.lineWidth = 3;
      ctx.strokeRect(-52, -26, 104, 42);
      ctx.restore();

      ctx.fillStyle = '#fef3c7';
      ctx.font = '900 50px Georgia, serif';
      wrapLines(ctx, `“${item.take}”`, 48, 185, 650, 62, 3);

      ctx.fillStyle = '#1c1917';
      ctx.fillRect(0, h - 78, w, 78);
      ctx.fillStyle = '#facc15';
      ctx.font = '800 22px monospace';
      ctx.fillText(item.chyron, 48, h - 32);
      break;
    }

    case 'teleshop': {
      // 80s QVC / Home Shopping Split Screen!
      ctx.fillStyle = '#1b1440';
      ctx.fillRect(0, 0, w, h);

      // Left showcase panel
      ctx.fillStyle = '#fef9c3';
      ctx.fillRect(42, 82, 560, 326);
      ctx.strokeStyle = '#ec4899';
      ctx.lineWidth = 5;
      ctx.strokeRect(42, 82, 560, 326);

      ctx.fillStyle = '#be185d';
      ctx.fillRect(42, 82, 560, 44);
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 22px "Segoe UI", sans-serif';
      ctx.fillText(`★ ${item.show} — TONIGHT'S STEAL!`, 60, 112);

      ctx.fillStyle = '#1e1b4b';
      ctx.font = '900 44px "Segoe UI", sans-serif';
      wrapLines(ctx, `“${item.take}”`, 66, 190, 510, 54, 3);

      // Right price-tag sidebar
      ctx.fillStyle = '#db2777';
      ctx.fillRect(628, 82, 290, 326);
      ctx.fillStyle = '#facc15';
      ctx.font = '900 58px monospace';
      ctx.fillText(item.extra, 652, 210);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 20px monospace';
      ctx.fillText('ONLY 3 TAKES LEFT!', 652, 265);
      ctx.fillStyle = '#4ade80';
      ctx.fillRect(652, 300, 240, 56);
      ctx.fillStyle = '#052e16';
      ctx.font = '900 24px monospace';
      ctx.fillText('CALL 1-800-BUY', 666, 336);

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, h - 66, w, 66);
      ctx.fillStyle = '#facc15';
      ctx.font = '800 21px monospace';
      ctx.fillText(item.chyron, 42, h - 26);
      break;
    }

    case 'sports': {
      // 80s Midnight Sports Center desk + scoreboard!
      ctx.fillStyle = '#111827';
      ctx.fillRect(0, 0, w, h);

      // Stadium diagonal floodlight beams
      ctx.fillStyle = 'rgba(250, 204, 21, 0.08)';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(280, 0);
      ctx.lineTo(620, h);
      ctx.lineTo(300, h);
      ctx.closePath();
      ctx.fill();

      // Scorebug top bar
      ctx.fillStyle = '#b91c1c';
      ctx.fillRect(0, 0, w, 64);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(42, 12, 290, 40);
      ctx.fillStyle = '#111827';
      ctx.font = '900 22px monospace';
      ctx.fillText(item.extra, 58, 40);

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 26px "Segoe UI", sans-serif';
      ctx.fillText(item.show, 354, 42);

      // Headline
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 54px "Segoe UI", sans-serif';
      wrapLines(ctx, `“${item.take}”`, 48, 195, 840, 64, 3);

      // Lower sports ticker
      ctx.fillStyle = '#facc15';
      ctx.fillRect(0, h - 74, w, 74);
      ctx.fillStyle = '#111827';
      ctx.font = '900 22px monospace';
      ctx.fillText(`▶ ${item.chyron}`, 44, h - 30);
      break;
    }

    case 'radar': {
      // Storm / Flight Doppler Radar!
      ctx.fillStyle = '#071c36';
      ctx.fillRect(0, 0, w, h);

      // Concentric radar rings on right
      const rx = w - 210;
      const ry = 250;
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.4)';
      ctx.lineWidth = 2;
      [60, 115, 170].forEach((r) => {
        ctx.beginPath();
        ctx.arc(rx, ry, r, 0, Math.PI * 2);
        ctx.stroke();
      });
      // Sweeping radar arm
      const angle = t * 5.5;
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx + Math.cos(angle) * 170, ry + Math.sin(angle) * 170);
      ctx.stroke();

      // Storm cell blip
      const rad = ctx.createRadialGradient(rx - 30, ry - 20, 8, rx - 30, ry - 20, 95);
      rad.addColorStop(0, 'rgba(239, 68, 68, 0.92)');
      rad.addColorStop(0.6, 'rgba(250, 204, 21, 0.55)');
      rad.addColorStop(1, 'rgba(34, 197, 94, 0)');
      ctx.fillStyle = rad;
      ctx.beginPath();
      ctx.arc(rx - 30, ry - 20, 95, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#dc2626';
      ctx.fillRect(0, 0, w, 62);
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 24px monospace';
      ctx.fillText(`⚠ ${item.show} // ${item.extra}`, 42, 40);

      ctx.fillStyle = '#fef08a';
      ctx.font = '900 48px "Segoe UI", sans-serif';
      wrapLines(ctx, `“${item.take}”`, 48, 185, 590, 60, 3);

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, h - 68, w, 68);
      ctx.fillStyle = '#4ade80';
      ctx.font = '800 20px monospace';
      ctx.fillText(item.chyron, 48, h - 26);
      break;
    }

    case 'talkshow': {
      // 80s Velvet Curtain Late-Night Talk Show!
      ctx.fillStyle = '#150d36';
      ctx.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 40) {
        ctx.fillStyle = x % 80 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.2)';
        ctx.fillRect(x, 0, 38, h);
      }
      // Neon marquee border
      ctx.strokeStyle = '#ff4fa3';
      ctx.lineWidth = 4;
      ctx.strokeRect(32, 32, w - 64, h - 64);
      ctx.strokeStyle = '#f5c451';
      ctx.lineWidth = 2;
      ctx.strokeRect(42, 42, w - 84, h - 84);

      ctx.fillStyle = '#f5c451';
      ctx.font = '900 24px monospace';
      ctx.fillText(`★ ${item.show} — ${item.extra}`, 68, 92);

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 52px Georgia, serif';
      wrapLines(ctx, `“${item.take}”`, 68, 200, 810, 64, 3);

      ctx.fillStyle = '#ff4fa3';
      ctx.fillRect(68, h - 110, 824, 46);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 20px monospace';
      ctx.fillText(item.chyron, 86, h - 80);
      break;
    }

    case 'teletext': {
      // Authentic 1986 Ceefax / Teletext page!
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = '#ffff00';
      ctx.font = '800 22px monospace';
      ctx.fillText(`${item.extra}   CEEFAX 1   ${item.show}`, 44, 46);

      ctx.fillStyle = '#0000cc';
      ctx.fillRect(40, 68, w - 80, 52);
      ctx.fillStyle = '#00ffff';
      ctx.font = '900 30px monospace';
      ctx.fillText('HOT TAKE TELETEXT SERVICE', 60, 105);

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 48px monospace';
      wrapLines(ctx, item.take.toUpperCase(), 48, 200, 860, 58, 3);

      // Blocky teletext poll bar
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(48, 390, 640, 26);
      ctx.fillStyle = '#00ff00';
      ctx.fillRect(688, 390, 224, 26);

      ctx.fillStyle = '#ffff00';
      ctx.font = '800 22px monospace';
      ctx.fillText(item.chyron, 48, h - 54);
      break;
    }

    case 'infomercial': {
      // Loud 2AM Infomercial!
      ctx.fillStyle = '#7f1d1d';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#991b1b';
      for (let i = -h; i < w + h; i += 84) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + 42, 0);
        ctx.lineTo(i + 42 - h * 0.45, h);
        ctx.lineTo(i - h * 0.45, h);
        ctx.closePath();
        ctx.fill();
      }
      // Yellow burst badge
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(w - 145, 165, 86, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#18181b';
      ctx.font = '900 24px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(item.extra, w - 145, 174);
      ctx.textAlign = 'left';

      ctx.fillStyle = '#fef08a';
      ctx.font = '900 24px monospace';
      ctx.fillText(item.show, 48, 72);

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 52px "Segoe UI", sans-serif';
      wrapLines(ctx, `“${item.take}”`, 48, 190, 660, 62, 3);

      ctx.fillStyle = '#18181b';
      ctx.fillRect(48, h - 104, w - 96, 60);
      ctx.fillStyle = '#4ade80';
      ctx.font = '800 24px monospace';
      ctx.fillText(item.chyron, 68, h - 66);
      break;
    }

    case 'conspiracy': {
      // 2AM Night-Vision Conspiracy / UFO Public Access!
      ctx.fillStyle = '#031209';
      ctx.fillRect(0, 0, w, h);

      // Green scope grid & crosshair
      ctx.strokeStyle = 'rgba(74, 222, 128, 0.22)';
      ctx.lineWidth = 1.5;
      for (let x = 0; x < w; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(w - 165, 225, 88, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(w - 265, 225);
      ctx.lineTo(w - 65, 225);
      ctx.moveTo(w - 165, 125);
      ctx.lineTo(w - 165, 325);
      ctx.stroke();

      ctx.fillStyle = '#4ade80';
      ctx.font = '800 22px monospace';
      ctx.fillText(`>>> ${item.show} // ${item.extra} <<<`, 48, 74);

      ctx.fillStyle = '#dcfce7';
      ctx.font = '900 50px monospace';
      wrapLines(ctx, item.take.toUpperCase(), 48, 195, 650, 62, 3);

      ctx.fillStyle = '#dc2626';
      ctx.fillRect(48, h - 98, w - 96, 52);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 21px monospace';
      ctx.fillText(item.chyron, 68, h - 64);
      break;
    }
  }
}

// ==========================================
// RULE CHANNELS (for Remote) & AUTHENTIC 80s NES START SCREEN
// ==========================================

function drawRuleChannel(
  ctx: CanvasRenderingContext2D,
  stepNum: string,
  kicker: string,
  headline: string,
  sub: string,
  accent: string
) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;
  ctx.fillStyle = '#060918';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#fcfcfc';
  ctx.lineWidth = 4;
  ctx.strokeRect(36, 30, w - 72, h - 60);

  ctx.fillStyle = '#f8b800';
  ctx.font = '800 120px "Press Start 2P", monospace';
  ctx.fillText(stepNum, 64, 210);

  ctx.fillStyle = accent;
  ctx.font = '700 18px "Press Start 2P", monospace';
  ctx.fillText(kicker, 64, 272);

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 30px "Press Start 2P", monospace';
  ctx.fillText(headline, 64, 336);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '600 22px monospace';
  ctx.fillText(sub, 64, 388);

  ctx.fillStyle = accent;
  ctx.fillRect(64, 434, 200, 10);
}

// User's custom pixel-art emblem SVG path (264x264 viewBox)
const USER_LOGO_SVG_PATH_D =
  'M88 0h88v8h-88ZM72 8h120v8h-120ZM56 16h152v8h-152ZM48 24h168v8h-168ZM40 32h184v8h-184ZM32 40h88v8h-88ZM144 40h88v8h-88ZM24 48h72v8h-72ZM168 48h72v8h-72ZM16 56h88v8h-88ZM160 56h88v8h-88ZM16 64h96v8h-96ZM152 64h96v8h-96ZM8 72h112v8h-112ZM144 72h112v8h-112ZM8 80h48v8h-48ZM64 80h64v8h-64ZM136 80h64v8h-64ZM208 80h48v8h-48ZM72 88h120v8h-120ZM80 96h104v8h-104ZM88 104h88v8h-88ZM0 88h48v32h-48ZM96 112h72v8h-72ZM216 88h48v32h-48ZM104 120h56v8h-56ZM0 120h40v24h-40ZM224 120h40v32h-40ZM0 144h48v32h-48ZM216 152h48v24h-48ZM8 176h48v8h-48ZM208 176h48v8h-48ZM8 184h56v8h-56ZM200 184h56v8h-56ZM16 192h56v8h-56ZM192 192h56v8h-56ZM16 200h64v8h-64ZM184 200h64v8h-64ZM24 208h64v8h-64ZM112 128h40v88h-40ZM176 208h64v8h-64ZM32 216h200v8h-200ZM40 224h184v8h-184ZM48 232h168v8h-168ZM56 240h152v8h-152ZM72 248h120v8h-120ZM88 256h88v8h-88Z';

let cachedLogoPath: Path2D | null = null;
function getUserLogoPath(): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  if (!cachedLogoPath) {
    cachedLogoPath = new Path2D(USER_LOGO_SVG_PATH_D);
  }
  return cachedLogoPath;
}

/**
 * Classic Sony Computer Entertainment (PS1 1995) style white boot screen
 * showcasing the user's custom SVG extruded into a floating 3D glossy black plastic emblem.
 */
function drawSceBootScreen(
  ctx: CanvasRenderingContext2D,
  localTime: number,
  duration: number,
  skipFadeOut = false,
  fullW = INTERNAL_WIDTH,
  fullH = INTERNAL_HEIGHT
) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;
  const ox = (fullW - w) / 2;
  const oy = (fullH - h) / 2;

  // Fade in smoothly; when seamlessly cross-morphing into the live Start Screen,
  // hold full studio brightness instead of dipping to black so there is zero gap!
  const fadeIn = Math.min(1, localTime / 0.45);
  const fadeOut =
    !skipFadeOut && localTime > duration - 0.55
      ? Math.max(0, (duration - localTime) / 0.55)
      : 1;
  const alpha = fadeIn * fadeOut;

  // Classic warm-white SCE studio backdrop spanning full viewport aspect (zero edge seams)
  ctx.fillStyle = '#050714';
  ctx.fillRect(0, 0, fullW, fullH);

  ctx.save();
  ctx.globalAlpha = alpha;

  const gradRadius = Math.max(fullW, fullH) * 0.62;
  const bgGrad = ctx.createRadialGradient(
    fullW / 2,
    fullH / 2,
    40,
    fullW / 2,
    fullH / 2,
    gradRadius
  );
  bgGrad.addColorStop(0, '#faf8f4');
  bgGrad.addColorStop(0.72, '#ebe7df');
  bgGrad.addColorStop(1, '#d8d3c8');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, fullW, fullH);

  // Align 960x540 logo & typography to exact center matching the live 960x540 game stage
  ctx.translate(ox, oy);

  // Subtle top serif brand masthead (classic SONY placement)
  ctx.textAlign = 'center';
  ctx.fillStyle = '#18181b';
  ctx.font = '700 32px "Newsreader", Georgia, serif';
  const topText = 'C O N T R O V E R S Y';
  ctx.fillText(topText, w / 2, 92);

  // Floating 3D extruded glossy black plastic logo in the center
  const logoPath = getUserLogoPath();
  if (logoPath) {
    const floatY = Math.sin(localTime * 2.2) * 8;
    const yaw = Math.sin(localTime * 1.45) * 0.24; // gentle 3D Y-axis float rotation
    const pitch = Math.cos(localTime * 1.15) * 0.08;
    const scaleBase = 0.72 * (0.94 + 0.06 * easeOutCubic(Math.min(1, localTime / 0.85)));

    const centerX = w / 2;
    const centerY = h / 2 - 4 + floatY;

    // Grounded soft studio shadow beneath the floating 3D emblem
    const shadowScale = 1 - floatY * 0.012;
    ctx.save();
    const shadowGrad = ctx.createRadialGradient(
      centerX,
      h / 2 + 114,
      8,
      centerX,
      h / 2 + 114,
      92 * shadowScale
    );
    shadowGrad.addColorStop(0, 'rgba(0, 0, 0, 0.26)');
    shadowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = shadowGrad;
    ctx.beginPath();
    ctx.ellipse(centerX, h / 2 + 114, 92 * shadowScale, 16 * shadowScale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Multi-slice 3D extrusion for authentic glossy black plastic depth (material="plastic", roughness=0.3)
    const layers = 18;
    const extrudeX = -Math.sin(yaw) * 20;
    const extrudeY = 9 + pitch * 14;
    const horizScale = Math.cos(yaw);

    for (let i = layers; i >= 0; i--) {
      const frac = i / layers; // 1 = back face, 0 = front face
      ctx.save();
      ctx.translate(centerX + extrudeX * frac, centerY + extrudeY * frac);
      ctx.transform(horizScale, pitch * 0.45, -Math.sin(yaw) * 0.08, 1, 0, 0);
      ctx.scale(scaleBase, scaleBase);
      ctx.translate(-132, -132);

      if (i === 0) {
        // Glossy black plastic front face with studio light gradient (roughness ~0.3)
        const sheenShift = Math.sin(localTime * 1.8) * 70;
        const frontGrad = ctx.createLinearGradient(
          -20 + sheenShift,
          -20,
          264 + sheenShift,
          264
        );
        frontGrad.addColorStop(0, '#3a3a44');
        frontGrad.addColorStop(0.28, '#141418');
        frontGrad.addColorStop(0.48, '#050507');
        frontGrad.addColorStop(0.62, '#2d2d36');
        frontGrad.addColorStop(1, '#070709');
        ctx.fillStyle = frontGrad;
        ctx.fill(logoPath);

        // Crisp subtle plastic specular highlight rim
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        ctx.lineWidth = 2.2;
        ctx.stroke(logoPath);
      } else {
        // Sculpted 3D plastic side-wall shading
        const shade = Math.round(14 + (1 - frac) * 34);
        ctx.fillStyle = `rgb(${shade}, ${shade}, ${shade + 4})`;
        ctx.fill(logoPath);
      }
      ctx.restore();
    }
  }

  // Classic SCE bottom stacked typography
  const textFade = easeOutCubic(Math.max(0, Math.min(1, (localTime - 0.35) / 0.65)));
  ctx.save();
  ctx.globalAlpha = alpha * textFade;
  ctx.fillStyle = '#141418';
  ctx.font = '700 22px "Newsreader", Georgia, serif';
  ctx.fillText('COMPUTER  ENTERTAINMENT', w / 2, h - 78);

  ctx.font = '700 12px "Space Grotesk", sans-serif';
  ctx.fillStyle = '#52525b';
  ctx.fillText('PRESENTS  •  TRADEMARK OF CONTROVERSY INTERACTIVE', w / 2, h - 48);
  ctx.restore();

  ctx.textAlign = 'left';
  ctx.restore();
}

/**
 * Authentic 1987 NES / Famicom CRT Start Screen!
 * Features arcade top HUD, brick-framed 3D extruded pixel logo, blinking ▶ cursor,
 * flashing "PRESS START BUTTON", and classic copyright footer.
 */
function drawNesStartScreen(
  ctx: CanvasRenderingContext2D,
  t: number,
  profile?: PlayerProfile
) {
  const w = INTERNAL_WIDTH;
  const h = INTERNAL_HEIGHT;

  // Classic NES deep midnight cabinet backdrop
  ctx.fillStyle = '#050714';
  ctx.fillRect(0, 0, w, h);

  // Subtle twinkling 8-bit pixel stars in upper background
  for (let i = 0; i < 28; i++) {
    const sx = ((i * 173 + 41) % (w - 80)) + 40;
    const sy = ((i * 89 + 55) % (h - 140)) + 70;
    const on = Math.sin(t * 3.2 + i * 1.7) > -0.2;
    if (on) {
      ctx.fillStyle = i % 3 === 0 ? '#3cbcfe' : i % 3 === 1 ? '#f8b800' : '#fcfcfc';
      ctx.fillRect(sx, sy, 4, 4);
    }
  }

  // Top Arcade HUD Strip (meaningful saved local player name, real HI score & career stats)
  const pName = profile?.displayName || 'GUEST';
  const hiLabel = formatHiScore(profile?.bestScore ?? 0);
  const careerLabel = `W:${String(profile?.wins ?? 0).padStart(2, '0')} GP:${String(profile?.gamesPlayed ?? 0).padStart(2, '0')}`;

  ctx.font = '700 16px "Press Start 2P", monospace';
  ctx.fillStyle = '#fcfcfc';
  ctx.fillText(`1P ${pName}`, 54, 52);

  ctx.fillStyle = '#f8b800';
  ctx.textAlign = 'center';
  ctx.fillText(hiLabel, w / 2, 52);

  ctx.fillStyle = '#3cbcfe';
  ctx.textAlign = 'right';
  ctx.fillText(careerLabel, w - 54, 52);
  ctx.textAlign = 'left';

  // NES Stepped Pixel Title Plaque (Brick-Red & Cobalt Frame with Gold Trim)
  const bx = 76;
  const by = 92;
  const bw = w - 152;
  const bh = 186;

  // Outer stepped shadow
  ctx.fillStyle = '#000000';
  ctx.fillRect(bx + 10, by + 10, bw, bh);

  // Outer white pixel frame
  ctx.fillStyle = '#fcfcfc';
  ctx.fillRect(bx - 6, by - 6, bw + 12, bh + 12);

  // Inner black border
  ctx.fillStyle = '#000000';
  ctx.fillRect(bx, by, bw, bh);

  // NES Royal Blue interior plaque
  ctx.fillStyle = '#0c1c70';
  ctx.fillRect(bx + 6, by + 6, bw - 12, bh - 12);

  // Top/bottom pixel accent stripes inside plaque
  ctx.fillStyle = '#f83800';
  ctx.fillRect(bx + 6, by + 6, bw - 12, 14);
  ctx.fillStyle = '#f8b800';
  ctx.fillRect(bx + 6, by + bh - 20, bw - 12, 14);

  // Corner rivets (classic NES title plaque bolts)
  const bolts = [
    [bx + 18, by + 30],
    [bx + bw - 26, by + 30],
    [bx + 18, by + bh - 38],
    [bx + bw - 26, by + bh - 38],
  ];
  ctx.fillStyle = '#f8b800';
  for (const [rx, ry] of bolts) {
    ctx.fillRect(rx, ry, 8, 8);
  }

  // Giant 3D Pixel-Extruded "CONTROVERSY" Logo
  ctx.textAlign = 'center';
  ctx.font = '700 54px "Press Start 2P", monospace';
  // Deep black shadow
  ctx.fillStyle = '#000000';
  ctx.fillText('CONTROVERSY', w / 2 + 6, by + 114);
  // Crimson mid extrusion
  ctx.fillStyle = '#f83800';
  ctx.fillText('CONTROVERSY', w / 2 + 3, by + 111);
  // Bright gold/white top face
  ctx.fillStyle = '#fcfcfc';
  ctx.fillText('CONTROVERSY', w / 2, by + 108);

  // Subtitle inside plaque
  ctx.font = '700 13px "Press Start 2P", monospace';
  ctx.fillStyle = '#f8b800';
  ctx.fillText('★ LATE-NIGHT PARTY DEBATE SYSTEM ★', w / 2, by + 150);

  // Classic NES Menu Options with blinking ▶ arcade cursor
  const blinkOn = Math.floor(t * 2.4) % 2 === 0;
  ctx.font = '700 19px "Press Start 2P", monospace';
  ctx.textAlign = 'left';

  const menuX = 276;
  // Row 1 (Selected)
  if (blinkOn) {
    ctx.fillStyle = '#f83800';
    ctx.fillText('▶', menuX - 34, 344);
  }
  ctx.fillStyle = '#fcfcfc';
  ctx.fillText('START PARTY GAME', menuX, 344);

  // Row 2
  ctx.fillStyle = '#6888fc';
  ctx.fillText('HOW TO PLAY (CH 01-04)', menuX, 386);

  // Flashing "PRESS START BUTTON" arcade callout
  ctx.textAlign = 'center';
  if (Math.floor(t * 2.8) % 2 === 0) {
    ctx.fillStyle = '#f8b800';
    ctx.font = '700 18px "Press Start 2P", monospace';
    ctx.fillText('PRESS START / CLICK SCREEN', w / 2, 444);
  }

  // Classic NES Copyright Footer
  ctx.fillStyle = '#93c5fd';
  ctx.font = '700 11px "Press Start 2P", monospace';
  ctx.fillText('© 1988 CONTROVERSY ENTERTAINMENT   •   INSERT HOT TAKE', w / 2, 496);
  ctx.textAlign = 'left';
}

// ==========================================
// MASTER TIMELINE BUILDER
// Act 1: 6 Funny Late-Night Channels -> Act 2: 22-Cut Parody Hot-Take Drumroll -> Act 3: NES Start Screen!
// ==========================================

interface TimelineSegment {
  id: string;
  start: number;
  end: number;
  kind: 'power' | 'skit' | 'take' | 'zap';
  skitId?: 'weather' | 'infomercial' | 'bars' | 'chef' | 'psychic' | 'debate';
  takeIndex?: number;
  chLabel: string;
  subLabel: string;
  intensity: number;
}

function buildMasterTimeline(): { segments: TimelineSegment[]; slamAt: number } {
  const segments: TimelineSegment[] = [];
  let cursor = 0;

  const push = (seg: Omit<TimelineSegment, 'start' | 'end'>, dur: number) => {
    segments.push({ ...seg, start: cursor, end: cursor + dur });
    cursor += dur;
  };

  // Tube warm-up beam
  push(
    {
      id: 'power',
      kind: 'power',
      skitId: 'weather',
      chLabel: 'CH 03',
      subLabel: 'WEATHER 24',
      intensity: 0.14,
    },
    0.55
  );

  // Act 1: 6 Funny Late-Night Channels
  const skits: {
    skitId: TimelineSegment['skitId'];
    ch: string;
    sub: string;
    hold: number;
    zap: number;
    intensity: number;
  }[] = [
    { skitId: 'weather', ch: 'CH 03', sub: 'WEATHER 24', hold: 0.96, zap: 0.18, intensity: 0.18 },
    { skitId: 'infomercial', ch: 'CH 07', sub: '1-800-HOT-TAKE', hold: 0.88, zap: 0.16, intensity: 0.25 },
    { skitId: 'bars', ch: 'CH 11', sub: 'OFF AIR', hold: 0.64, zap: 0.15, intensity: 0.31 },
    { skitId: 'chef', ch: 'CH 15', sub: 'MIDNIGHT CHEF', hold: 0.82, zap: 0.14, intensity: 0.37 },
    { skitId: 'psychic', ch: 'CH 19', sub: 'PSYCHIC LINE', hold: 0.76, zap: 0.13, intensity: 0.43 },
    { skitId: 'debate', ch: 'CH 23', sub: 'PUBLIC ACCESS', hold: 0.68, zap: 0.12, intensity: 0.5 },
  ];

  skits.forEach((s, i) => {
    push(
      {
        id: `skit-${i}`,
        kind: 'skit',
        skitId: s.skitId,
        chLabel: s.ch,
        subLabel: s.sub,
        intensity: s.intensity,
      },
      s.hold
    );
    push(
      {
        id: `skit-zap-${i}`,
        kind: 'zap',
        skitId: skits[i + 1]?.skitId,
        takeIndex: i === skits.length - 1 ? 0 : undefined,
        chLabel: 'TUNING',
        subLabel: 'ZAP',
        intensity: s.intensity + 0.06,
      },
      s.zap
    );
  });

  // Act 2: Extended 22-Cut Parody Hot-Take Drumroll!
  // Drummer curve: slow (0.54s) -> steady -> fast -> frantic nonstop blur (0.028s)!
  const totalTakes = PARODY_HOT_TAKE_CHANNELS.length;
  for (let i = 0; i < totalTakes; i++) {
    const p = i / (totalTakes - 1);
    const holdDur = 0.028 + 0.51 * Math.pow(1 - p, 2.25);
    const zapDur = 0.018 + 0.095 * Math.pow(1 - p, 1.9);
    const item = PARODY_HOT_TAKE_CHANNELS[i];
    const intensity = 0.54 + p * 0.46;

    push(
      {
        id: `take-${i}`,
        kind: 'take',
        takeIndex: i,
        chLabel: item.ch,
        subLabel: item.show,
        intensity,
      },
      holdDur
    );

    push(
      {
        id: `take-zap-${i}`,
        kind: 'zap',
        takeIndex: i === totalTakes - 1 ? undefined : i + 1,
        chLabel: 'ZAP',
        subLabel: 'DRUMROLL',
        intensity: Math.min(1, intensity + 0.1),
      },
      i === totalTakes - 1 ? 0.16 : zapDur
    );
  }

  return { segments, slamAt: cursor };
}

export const MASTER_TIMELINE = buildMasterTimeline();
export const BOOT_LOGO_DURATION_SEC = 3.5;
export const BOOT_BLACK_GAP_SEC = 0.35;

export const REMOTE_CHANNELS = [
  { ch: 'CH 01', name: 'PITCH', desc: 'Step 1: Drop a hot take' },
  { ch: 'CH 02', name: 'CHECK', desc: 'Step 2: >50% must disagree' },
  { ch: 'CH 03', name: 'CURVEBALL', desc: 'Step 3: Sabotage the speaker' },
  { ch: 'CH 04', name: 'THE FLIP', desc: 'Step 4: Flip skeptics to score' },
  { ch: 'CH 05', name: 'NES START', desc: 'Locked on NES Start Screen' },
];

export function CrtIntroCanvas({
  concept,
  replayKey,
  startOffsetSec = 0,
  remoteChannel,
  remotePowered,
  soundEnabled,
  fullscreen = false,
  embedInDomCrt = false,
  useIntroWebglFilter = true,
  overrideCrtSettings = null,
  standby = false,
  onStandbyPowerOn,
  onSeamlessBootMorphStart,
  onIntroActChange,
  onBootComplete,
  onPhaseChange,
  onStartGame,
}: CrtIntroCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [glError, setGlError] = useState<string | null>(null);
  const isLockedRef = useRef(false);
  const bootCompleteFiredRef = useRef(false);
  const seamlessMorphFiredRef = useRef(false);
  const lastActRef = useRef<'tv' | 'boot' | null>(null);

  const propsRef = useRef({
    concept,
    remoteChannel,
    remotePowered,
    soundEnabled,
    fullscreen,
    embedInDomCrt,
    useIntroWebglFilter,
    overrideCrtSettings,
    standby,
    onStandbyPowerOn,
    onSeamlessBootMorphStart,
    onIntroActChange,
    onBootComplete,
    onPhaseChange,
  });
  propsRef.current = {
    concept,
    remoteChannel,
    remotePowered,
    soundEnabled,
    fullscreen,
    embedInDomCrt,
    useIntroWebglFilter,
    overrideCrtSettings,
    standby,
    onStandbyPowerOn,
    onSeamlessBootMorphStart,
    onIntroActChange,
    onBootComplete,
    onPhaseChange,
  };

  const remoteStateRef = useRef({
    lastChannel: remoteChannel,
    zapStartedAt: -999,
    lastPowered: remotePowered,
    powerChangedAt: performance.now() / 1000,
  });

  useEffect(() => {
    const nowSec = performance.now() / 1000;
    if (remoteStateRef.current.lastChannel !== remoteChannel) {
      remoteStateRef.current.lastChannel = remoteChannel;
      remoteStateRef.current.zapStartedAt = nowSec;
      if (soundEnabled && remotePowered) {
        retroAudio.playZap(0.15);
      }
    }
    if (remoteStateRef.current.lastPowered !== remotePowered) {
      remoteStateRef.current.lastPowered = remotePowered;
      remoteStateRef.current.powerChangedAt = nowSec;
      if (soundEnabled && remotePowered) {
        retroAudio.playPowerOn();
      }
    }
  }, [remoteChannel, remotePowered, soundEnabled]);

  const seqStartRef = useRef<number>(performance.now() / 1000);
  const firedSoundsRef = useRef<Set<string>>(new Set());
  const lastReportRef = useRef<string>('');
  const profileRef = useRef<PlayerProfile>(loadPlayerProfile());

  useEffect(() => {
    seqStartRef.current = performance.now() / 1000 - startOffsetSec;
    firedSoundsRef.current.clear();
    lastReportRef.current = '';
    profileRef.current = loadPlayerProfile();
    isLockedRef.current = false;
    bootCompleteFiredRef.current = false;
    seamlessMorphFiredRef.current = false;
    lastActRef.current = null;
    if (!standby && propsRef.current.soundEnabled && startOffsetSec === 0) {
      retroAudio.playPowerOn();
    }
  }, [concept, replayKey, startOffsetSec, standby]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext('webgl', { antialias: false });
    if (!gl) {
      setGlError('WebGL is not supported in this browser.');
      return;
    }

    let program: WebGLProgram | null = null;
    try {
      const vs = compileShader(gl, gl.VERTEX_SHADER, CRT_VERTEX_SHADER);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, CRT_FRAGMENT_SHADER);
      program = gl.createProgram();
      if (!program) throw new Error('Failed to create program');
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) ?? 'Link error');
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    } catch (err) {
      setGlError(err instanceof Error ? err.message : 'Shader error');
      return;
    }

    setGlError(null);
    gl.useProgram(program);

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const posLoc = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const u = {
      resolution: gl.getUniformLocation(program, 'u_resolution'),
      time: gl.getUniformLocation(program, 'u_time'),
      curvature: gl.getUniformLocation(program, 'u_curvature'),
      cornerRadius: gl.getUniformLocation(program, 'u_cornerRadius'),
      aberration: gl.getUniformLocation(program, 'u_aberration'),
      bloom: gl.getUniformLocation(program, 'u_bloom'),
      scanlineIntensity: gl.getUniformLocation(program, 'u_scanlineIntensity'),
      scanlineCount: gl.getUniformLocation(program, 'u_scanlineCount'),
      grain: gl.getUniformLocation(program, 'u_grain'),
      vignette: gl.getUniformLocation(program, 'u_vignette'),
      phosphorMask: gl.getUniformLocation(program, 'u_phosphorMask'),
      flicker: gl.getUniformLocation(program, 'u_flicker'),
      humBar: gl.getUniformLocation(program, 'u_humBar'),
      glare: gl.getUniformLocation(program, 'u_glare'),
      staticNoise: gl.getUniformLocation(program, 'u_staticNoise'),
      verticalRoll: gl.getUniformLocation(program, 'u_verticalRoll'),
      powerOn: gl.getUniformLocation(program, 'u_powerOn'),
      hTear: gl.getUniformLocation(program, 'u_hTear'),
    };

    const offscreen = document.createElement('canvas');
    offscreen.width = INTERNAL_WIDTH;
    offscreen.height = INTERNAL_HEIGHT;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;

    let rafId = 0;

    const triggerSoundOnce = (id: string, fn: () => void) => {
      if (!firedSoundsRef.current.has(id)) {
        firedSoundsRef.current.add(id);
        if (propsRef.current.soundEnabled) {
          fn();
        }
      }
    };

    const reportStatus = (
      channelLabel: string,
      isLockedOnTitle: boolean,
      progressLabel: string
    ) => {
      isLockedRef.current = isLockedOnTitle;
      const key = `${channelLabel}|${isLockedOnTitle}|${progressLabel}`;
      if (lastReportRef.current !== key) {
        lastReportRef.current = key;
        propsRef.current.onPhaseChange?.({
          channelLabel,
          isLockedOnTitle,
          progressLabel,
        });
      }
    };

    const drawSkitById = (
      skitId: TimelineSegment['skitId'],
      t: number
    ) => {
      if (skitId === 'weather') drawWeatherChannel(ctx, t);
      else if (skitId === 'infomercial') drawInfomercialChannel(ctx, t);
      else if (skitId === 'bars') drawTestBarsChannel(ctx);
      else if (skitId === 'chef') drawMidnightChefChannel(ctx, t);
      else if (skitId === 'psychic') drawPsychicHotlineChannel(ctx, t);
      else drawPublicAccessDebate(ctx, t);
    };

    const render = (nowMs: number) => {
      const nowSec = nowMs / 1000;
      const elapsed = Math.max(0, nowSec - seqStartRef.current);
      const {
        concept: activeConcept,
        remoteChannel: rCh,
        remotePowered: rPow,
        fullscreen: isFs,
        embedInDomCrt: isEmbedded,
        useIntroWebglFilter: webglFilterOn,
        overrideCrtSettings: crtOverride,
        standby: isStandby,
      } = propsRef.current;

      const box = containerRef.current;
      const rect = box
        ? box.getBoundingClientRect()
        : { width: INTERNAL_WIDTH, height: INTERNAL_HEIGHT };

      // Match offscreen 2D canvas aspect ratio to viewport when fullscreen/embedded
      // so the 960x540 Boot Logo & live 960x540 Start Screen share 100% identical scale on any monitor!
      let offW = INTERNAL_WIDTH;
      let offH = INTERNAL_HEIGHT;
      if ((isFs || isEmbedded) && rect.width > 0 && rect.height > 0) {
        const viewAspect = rect.width / rect.height;
        const baseAspect = INTERNAL_WIDTH / INTERNAL_HEIGHT;
        if (viewAspect >= baseAspect) {
          offH = INTERNAL_HEIGHT;
          offW = Math.max(INTERNAL_WIDTH, Math.min(1800, Math.round(INTERNAL_HEIGHT * viewAspect)));
        } else {
          offW = INTERNAL_WIDTH;
          offH = Math.max(INTERNAL_HEIGHT, Math.min(1400, Math.round(INTERNAL_WIDTH / viewAspect)));
        }
      }
      if (offscreen.width !== offW || offscreen.height !== offH) {
        offscreen.width = offW;
        offscreen.height = offH;
      }

      // Helper to render any 960x540 TV broadcast edge-to-edge (aspect-correct cover, zero bars)
      const drawBroadcastFrame = (drawFn: () => void) => {
        if (offW === INTERNAL_WIDTH && offH === INTERNAL_HEIGHT) {
          drawFn();
          return;
        }
        const coverScale = Math.max(offW / INTERNAL_WIDTH, offH / INTERNAL_HEIGHT);
        const tx = (offW - INTERNAL_WIDTH * coverScale) / 2;
        const ty = (offH - INTERNAL_HEIGHT * coverScale) / 2;
        ctx.save();
        ctx.translate(tx, ty);
        ctx.scale(coverScale, coverScale);
        drawFn();
        ctx.restore();
      };

      const notifyAct = (act: 'tv' | 'boot') => {
        if (lastActRef.current !== act) {
          lastActRef.current = act;
          propsRef.current.onIntroActChange?.(act);
        }
      };

      let crt: CrtSettings = EDITORIAL_SETTINGS;
      let staticNoise = 0;
      let verticalRoll = 0;
      let powerOn = 1;
      let hTear = 0;

      if (isStandby) {
        // Powered-off CRT glass look (zero static/flicker/humBar, crisp ambient glare & dark glass)
        crt = {
          ...NES_ARCADE_SETTINGS,
          aberration: 0.14,
          bloom: 0.28,
          scanlineIntensity: 0.12,
          grain: 0.02,
          phosphorMask: 0.06,
          flicker: 0,
          humBar: 0,
          glare: 0.24,
          vignette: 0.88,
        };
        staticNoise = 0;
        hTear = 0;
        drawPoweredOffTvScreen(ctx, nowSec, offW, offH);
        reportStatus('TV OFF // STANDBY', false, 'Click screen to power on CRT & enable audio');
      } else if (activeConcept === 'master') {
        const { segments, slamAt } = MASTER_TIMELINE;

        if (elapsed < slamAt) {
          notifyAct('tv');
          const seg =
            segments.find((s) => elapsed >= s.start && elapsed < s.end) ??
            segments[segments.length - 1];
          const segDur = Math.max(0.001, seg.end - seg.start);
          const localT = (elapsed - seg.start) / segDur;

          crt = lerpCrtSettings(VHS_SETTINGS, EXTREME_CRT_SETTINGS, seg.intensity);

          if (seg.kind === 'power') {
            powerOn = easeOutCubic(localT);
            staticNoise = 0.25 * (1 - powerOn);
            drawBroadcastFrame(() => {
              drawSkitById('weather', elapsed);
              drawOsd(ctx, seg.chLabel, seg.subLabel, powerOn);
            });
            reportStatus('POWER ON', false, 'Warming up CRT tube...');
          } else if (seg.kind === 'skit') {
            drawBroadcastFrame(() => {
              drawSkitById(seg.skitId, elapsed);
              drawOsd(ctx, seg.chLabel, seg.subLabel, 1);
            });
            reportStatus(
              `${seg.chLabel} // ${seg.subLabel}`,
              false,
              'Act 1: Late-night channel surf...'
            );
          } else if (seg.kind === 'take') {
            const idx = seg.takeIndex ?? 0;
            const speedP = idx / (PARODY_HOT_TAKE_CHANNELS.length - 1);
            hTear = 0.1 + speedP * 0.45;
            if (speedP > 0.62) {
              verticalRoll = Math.sin(elapsed * 48) * 0.045 * speedP;
            }
            drawBroadcastFrame(() => {
              drawParodyTakeChannel(ctx, PARODY_HOT_TAKE_CHANNELS[idx], elapsed);
              drawOsd(ctx, seg.chLabel, seg.subLabel, 1);
            });
            reportStatus(
              `${seg.chLabel} // ${seg.subLabel}`,
              false,
              speedP < 0.38
                ? 'Act 2: Parody hot-take channels...'
                : speedP < 0.78
                  ? 'Act 2: Accelerating drumroll...'
                  : 'Act 2: NONSTOP CHANNEL BLUR!!'
            );
          } else {
            const pitchBoost = 0.9 + seg.intensity * 0.85;
            triggerSoundOnce(seg.id, () =>
              retroAudio.playZap(Math.min(0.14, segDur * 0.95), pitchBoost)
            );
            staticNoise = Math.sin(localT * Math.PI) * (0.86 + seg.intensity * 0.14);
            verticalRoll =
              (seg.intensity > 0.7 ? 1 : -1) * localT * (0.65 + seg.intensity * 0.65);
            hTear = 0.95;

            drawBroadcastFrame(() => {
              if (seg.takeIndex !== undefined) {
                drawParodyTakeChannel(ctx, PARODY_HOT_TAKE_CHANNELS[seg.takeIndex], elapsed);
              } else if (seg.skitId) {
                drawSkitById(seg.skitId, elapsed);
              } else {
                drawNesStartScreen(ctx, elapsed, profileRef.current);
              }
            });
          }
        } else if (
          propsRef.current.onSeamlessBootMorphStart ||
          elapsed < slamAt + BOOT_LOGO_DURATION_SEC
        ) {
          // Act 3: Classic Sony Computer Entertainment-style Boot Logo Screen!
          notifyAct('boot');
          triggerSoundOnce('master-boot-logo', () => retroAudio.playSceBootChime());
          const bootLocalT = elapsed - slamAt;
          const bootSettle = easeInOutCubic(Math.min(1, bootLocalT / 0.85));
          crt = lerpCrtSettings(VHS_SETTINGS, NES_ARCADE_SETTINGS, bootSettle);

          if (bootLocalT < 0.14) {
            const flashDecay = 1 - bootLocalT / 0.14;
            staticNoise = flashDecay * 0.55;
            hTear = flashDecay * 0.6;
          }

          const isSeamless = Boolean(propsRef.current.onSeamlessBootMorphStart);
          if (isSeamless) {
            // Hand off cleanly to SimulatedDemoPage's frame-synced CRT Beam Collapse -> Snap-Open transition
            if (bootLocalT >= BOOT_LOGO_DURATION_SEC - 0.9 && !seamlessMorphFiredRef.current) {
              seamlessMorphFiredRef.current = true;
              propsRef.current.onSeamlessBootMorphStart?.();
            }
          } else {
            const warpWindow = 0.85;
            if (
              propsRef.current.onBootComplete &&
              bootLocalT > BOOT_LOGO_DURATION_SEC - warpWindow
            ) {
              const warpT = easeInOutCubic(
                (bootLocalT - (BOOT_LOGO_DURATION_SEC - warpWindow)) / warpWindow
              );
              crt = {
                ...crt,
                curvature: crt.curvature + (1.05 - crt.curvature) * warpT,
                aberration: crt.aberration + (1.15 - crt.aberration) * warpT,
                bloom: crt.bloom + (0.92 - crt.bloom) * warpT,
                vignette: crt.vignette + (0.92 - crt.vignette) * warpT,
              };
            }
          }

          drawSceBootScreen(
            ctx,
            bootLocalT,
            BOOT_LOGO_DURATION_SEC,
            isSeamless,
            offW,
            offH
          );
          reportStatus(
            'BOOT // LOGO',
            false,
            'Act 3: Computer Entertainment Boot Screen...'
          );
        } else if (elapsed < slamAt + BOOT_LOGO_DURATION_SEC + BOOT_BLACK_GAP_SEC) {
          // Brief crisp dark CRT sync pause before NES Start Screen boots in
          crt = NES_ARCADE_SETTINGS;
          ctx.fillStyle = '#050714';
          ctx.fillRect(0, 0, offW, offH);
          reportStatus('LOADING...', false, 'Booting cartridge...');
        } else {
          // Act 4: Either hand off smoothly to live interactive Start Screen, or draw static NES Start Screen
          triggerSoundOnce('master-slam', () => retroAudio.playNesStartLock());

          if (propsRef.current.onBootComplete) {
            if (!bootCompleteFiredRef.current) {
              bootCompleteFiredRef.current = true;
              propsRef.current.onBootComplete();
            }
            crt = NES_ARCADE_SETTINGS;
            ctx.fillStyle = '#050714';
            ctx.fillRect(0, 0, offW, offH);
          } else {
            const startAt = slamAt + BOOT_LOGO_DURATION_SEC + BOOT_BLACK_GAP_SEC;
            const sinceStart = elapsed - startAt;
            const settleT = easeInOutCubic(sinceStart / 2.0);
            crt = NES_ARCADE_SETTINGS;

            if (sinceStart < 0.14) {
              const flashDecay = 1 - sinceStart / 0.14;
              staticNoise = flashDecay * 0.45;
              hTear = flashDecay * 0.55;
            }

            drawBroadcastFrame(() => {
              drawNesStartScreen(ctx, elapsed, profileRef.current);
              const osdAlpha = Math.max(0, 1 - Math.max(0, sinceStart - 1.5) / 0.8);
              drawOsd(ctx, 'CH 02', 'NES // LOCKED', osdAlpha);
            });
            reportStatus(
              'CH 02 // NES START',
              true,
              settleT < 1
                ? 'Settling into Playable CRT...'
                : 'Press Enter or click screen to play!'
            );
          }
        }
      } else {
        // Remote Control Mode
        const pElapsed = nowSec - remoteStateRef.current.powerChangedAt;
        if (!rPow) {
          powerOn = Math.max(0, 1 - easeOutCubic(pElapsed / 0.35));
        } else {
          powerOn = Math.min(1, easeOutCubic(pElapsed / 0.55));
        }

        const zapElapsed = nowSec - remoteStateRef.current.zapStartedAt;
        if (zapElapsed >= 0 && zapElapsed < 0.24) {
          const p = zapElapsed / 0.24;
          staticNoise = Math.sin(p * Math.PI) * 0.92;
          verticalRoll = (1 - p) * 0.45;
          hTear = Math.sin(p * Math.PI) * 0.9;
          crt = lerpCrtSettings(EXTREME_CRT_SETTINGS, EDITORIAL_SETTINGS, p);
        } else {
          crt = rCh === 4 ? PLAYABLE_SETTINGS : EDITORIAL_SETTINGS;
        }

        const chMeta = REMOTE_CHANNELS[rCh] ?? REMOTE_CHANNELS[0];
        if (rCh === 0) {
          drawRuleChannel(
            ctx,
            '01',
            'STEP 1 // PREP PHASE',
            'PITCH A HOT TAKE',
            'Freeform, Random Category, or Hardcore pre-written takes.',
            '#fb923c'
          );
        } else if (rCh === 1) {
          drawRuleChannel(
            ctx,
            '02',
            'STEP 2 // CHECK',
            '>50% MUST DISAGREE',
            'Too agreeable? You get 1 Mulligan retry before your turn skips.',
            '#f83800'
          );
        } else if (rCh === 2) {
          drawRuleChannel(
            ctx,
            '03',
            'STEP 3 // SABOTAGE',
            'DROP A CURVEBALL',
            'After 15s, anyone can hijack the speech with a wild constraint.',
            '#f8b800'
          );
        } else if (rCh === 3) {
          drawRuleChannel(
            ctx,
            '04',
            'STEP 4 // VERDICT',
            'FLIP THE SKEPTICS',
            '+1 pt per flip. Lone AGREE Co-Signer gets +1. Flippers reload CB.',
            '#4ade80'
          );
        } else {
          drawNesStartScreen(ctx, nowSec, profileRef.current);
        }

        const osdFade =
          zapElapsed < 0 ? 1 : Math.max(0.25, 1 - Math.max(0, zapElapsed - 1.4) / 0.8);
        drawOsd(ctx, chMeta.ch, chMeta.name, osdFade);
        reportStatus(
          `${chMeta.ch} // ${chMeta.name}`,
          rCh === 4 && rPow,
          rPow ? chMeta.desc : 'TV Powered Off'
        );
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const displayW = Math.max(1, Math.min(1920, Math.floor(rect.width * dpr)));
      const displayH = Math.max(1, Math.min(1080, Math.floor(rect.height * dpr)));
      if (canvas.width !== displayW || canvas.height !== displayH) {
        canvas.width = displayW;
        canvas.height = displayH;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);

      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, offscreen);

      const effectiveCrt = crtOverride ?? crt;

      gl.uniform2f(u.resolution, canvas.width, canvas.height);
      gl.uniform1f(u.time, nowSec);
      if (isEmbedded) {
        // Parent <CrtDomWrapper> owns the shared barrel distortion curve so Boot -> Start morphs with zero jump,
        // while CrtIntroCanvas keeps the FULL lush WebGL Intro CRT filter (bloom, RGB split, scanlines,
        // phosphor triad mask, grain, vignette, flicker, hum bar & glass glare) active!
        gl.uniform1f(u.curvature, 0);
        gl.uniform1f(u.cornerRadius, 0);
        if (webglFilterOn) {
          gl.uniform1f(u.aberration, effectiveCrt.aberration);
          gl.uniform1f(u.bloom, effectiveCrt.bloom);
          gl.uniform1f(u.scanlineIntensity, effectiveCrt.scanlineIntensity);
          gl.uniform1f(u.scanlineCount, effectiveCrt.scanlineCount);
          gl.uniform1f(u.grain, effectiveCrt.grain);
          gl.uniform1f(u.vignette, effectiveCrt.vignette);
          gl.uniform1f(u.phosphorMask, effectiveCrt.phosphorMask);
          gl.uniform1f(u.flicker, effectiveCrt.flicker);
          gl.uniform1f(u.humBar, effectiveCrt.humBar);
          gl.uniform1f(u.glare, effectiveCrt.glare);
        } else {
          gl.uniform1f(u.aberration, 0);
          gl.uniform1f(u.bloom, 0);
          gl.uniform1f(u.scanlineIntensity, 0);
          gl.uniform1f(u.scanlineCount, effectiveCrt.scanlineCount);
          gl.uniform1f(u.grain, 0);
          gl.uniform1f(u.vignette, 0);
          gl.uniform1f(u.phosphorMask, 0);
          gl.uniform1f(u.flicker, 0);
          gl.uniform1f(u.humBar, 0);
          gl.uniform1f(u.glare, 0);
        }
      } else {
        gl.uniform1f(u.curvature, effectiveCrt.curvature);
        gl.uniform1f(u.cornerRadius, isFs ? 0 : effectiveCrt.cornerRadius);
        gl.uniform1f(u.aberration, effectiveCrt.aberration);
        gl.uniform1f(u.bloom, effectiveCrt.bloom);
        gl.uniform1f(u.scanlineIntensity, effectiveCrt.scanlineIntensity);
        gl.uniform1f(u.scanlineCount, effectiveCrt.scanlineCount);
        gl.uniform1f(u.grain, effectiveCrt.grain);
        gl.uniform1f(u.vignette, effectiveCrt.vignette);
        gl.uniform1f(u.phosphorMask, effectiveCrt.phosphorMask);
        gl.uniform1f(u.flicker, effectiveCrt.flicker);
        gl.uniform1f(u.humBar, effectiveCrt.humBar);
        gl.uniform1f(u.glare, effectiveCrt.glare);
      }
      gl.uniform1f(u.staticNoise, staticNoise);
      gl.uniform1f(u.verticalRoll, verticalRoll);
      gl.uniform1f(u.powerOn, powerOn);
      gl.uniform1f(u.hTear, hTear);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
      gl.deleteTexture(texture);
      gl.deleteBuffer(posBuf);
      if (program) gl.deleteProgram(program);
    };
  }, []);

  if (glError) {
    return (
      <div className="callout callout-warning">
        <strong>WebGL Error:</strong> {glError}
      </div>
    );
  }

  const handleCanvasClick = () => {
    if (propsRef.current.standby && propsRef.current.onStandbyPowerOn) {
      retroAudio.unlock();
      propsRef.current.onStandbyPowerOn();
      return;
    }
    if (isLockedRef.current && onStartGame) {
      onStartGame();
    }
  };

  if (fullscreen || embedInDomCrt) {
    return (
      <div
        ref={containerRef}
        className="crt-intro-fullscreen-box"
        onClick={handleCanvasClick}
        style={{ cursor: standby ? 'pointer' : undefined }}
      >
        <canvas ref={canvasRef} className="crt-webgl-canvas" />
      </div>
    );
  }

  return (
    <div
      className="crt-monitor-frame"
      onClick={handleCanvasClick}
      style={{ cursor: standby || onStartGame ? 'pointer' : undefined }}
    >
      <div ref={containerRef} className="crt-aspect-box">
        <canvas ref={canvasRef} className="crt-webgl-canvas" />
      </div>
    </div>
  );
}
