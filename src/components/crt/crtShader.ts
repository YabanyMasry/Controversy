export interface CrtSettings {
  /** Convex barrel curvature (0 = flat, 0.35 = deep CRT tube) */
  curvature: number;
  /** Rounded inner glass bezel corner radius (0 = sharp, 0.14 = vintage TV) */
  cornerRadius: number;
  /** RGB channel separation / chromatic aberration strength (0 - 1) */
  aberration: number;
  /** Phosphor bloom / orange-blue edge halo intensity (0 - 1) */
  bloom: number;
  /** Horizontal scanline darkness (0 - 1) */
  scanlineIntensity: number;
  /** Virtual CRT scanline count (180 - 540) */
  scanlineCount: number;
  /** Static paper/phosphor grain opacity (0 - 0.35) */
  grain: number;
  /** Radial corner vignette strength (0 - 1) */
  vignette: number;
  /** Subtle RGB triad shadow-mask strength (0 - 0.5) */
  phosphorMask: number;
  /** Subtle CRT brightness micro-flicker (0 - 0.15) */
  flicker: number;
  /** Rolling broadcast refresh hum bar (0 - 0.3) */
  humBar: number;
  /** Subtle curved glass reflection (0 - 0.3) */
  glare: number;
}

export type OuterBezelStyle =
  | 'trinitron'
  | 'woodgrain'
  | 'arcade'
  | 'ambilight'
  | 'void';

export const OUTER_BEZEL_STYLES: {
  id: OuterBezelStyle;
  label: string;
  desc: string;
}[] = [
  { id: 'trinitron', label: '80s Sony Bezel', desc: 'Matte charcoal CRT casing + power LED' },
  { id: 'woodgrain', label: '70s Woodgrain TV', desc: 'Walnut console cabinet surround' },
  { id: 'arcade', label: 'Neon Arcade Cab', desc: 'Midnight cobalt bezel + gold pinstripe' },
  { id: 'ambilight', label: 'Phosphor Ambilight', desc: 'Soft 2 AM cobalt/amber room spill' },
  { id: 'void', label: 'Pure Pitch Black', desc: 'Complete #000000 dark surround' },
];

export interface CrtPreset {
  id: string;
  label: string;
  settings: CrtSettings;
}

export const CRT_PRESETS: CrtPreset[] = [
  {
    id: 'nes-arcade',
    label: 'NES Arcade Tube',
    settings: {
      curvature: 0.19,
      cornerRadius: 0.16,
      aberration: 0.82,
      bloom: 0.74,
      scanlineIntensity: 0.85,
      scanlineCount: 220,
      grain: 0.06,
      vignette: 1,
      phosphorMask: 0.13,
      flicker: 0.12,
      humBar: 0.09,
      glare: 0.18,
    },
  },
  {
    id: 'intro-tv',
    label: 'Intro Broadcast CRT',
    settings: {
      curvature: 0.34,
      cornerRadius: 0.1,
      aberration: 0.78,
      bloom: 0.76,
      scanlineIntensity: 0.48,
      scanlineCount: 250,
      grain: 0.22,
      vignette: 0.74,
      phosphorMask: 0.24,
      flicker: 0.055,
      humBar: 0.16,
      glare: 0.13,
    },
  },
  {
    id: 'editorial',
    label: 'Warm Editorial CRT',
    settings: {
      curvature: 0.22,
      cornerRadius: 0.08,
      aberration: 0.45,
      bloom: 0.55,
      scanlineIntensity: 0.34,
      scanlineCount: 300,
      grain: 0.14,
      vignette: 0.58,
      phosphorMask: 0.16,
      flicker: 0.025,
      humBar: 0.06,
      glare: 0.1,
    },
  },
  {
    id: 'playable',
    label: 'Subtle Glass (Playable UI)',
    settings: {
      curvature: 0.1,
      cornerRadius: 0.045,
      aberration: 0.2,
      bloom: 0.28,
      scanlineIntensity: 0.18,
      scanlineCount: 420,
      grain: 0.07,
      vignette: 0.34,
      phosphorMask: 0.08,
      flicker: 0.01,
      humBar: 0.0,
      glare: 0.07,
    },
  },
  {
    id: 'broadcast',
    label: '90s Studio Monitor',
    settings: {
      curvature: 0.18,
      cornerRadius: 0.065,
      aberration: 0.35,
      bloom: 0.42,
      scanlineIntensity: 0.42,
      scanlineCount: 280,
      grain: 0.1,
      vignette: 0.5,
      phosphorMask: 0.28,
      flicker: 0.02,
      humBar: 0.08,
      glare: 0.14,
    },
  },
  {
    id: 'vhs',
    label: 'Late-Night VHS',
    settings: {
      curvature: 0.34,
      cornerRadius: 0.12,
      aberration: 0.85,
      bloom: 0.72,
      scanlineIntensity: 0.52,
      scanlineCount: 220,
      grain: 0.24,
      vignette: 0.78,
      phosphorMask: 0.22,
      flicker: 0.06,
      humBar: 0.18,
      glare: 0.12,
    },
  },
  {
    id: 'bypass',
    label: 'Raw (Bypass)',
    settings: {
      curvature: 0,
      cornerRadius: 0,
      aberration: 0,
      bloom: 0,
      scanlineIntensity: 0,
      scanlineCount: 360,
      grain: 0,
      vignette: 0,
      phosphorMask: 0,
      flicker: 0,
      humBar: 0,
      glare: 0,
    },
  },
];

export const EXTREME_CRT_SETTINGS: CrtSettings = {
  curvature: 0.44,
  cornerRadius: 0.14,
  aberration: 1.15,
  bloom: 0.9,
  scanlineIntensity: 0.68,
  scanlineCount: 185,
  grain: 0.3,
  vignette: 0.88,
  phosphorMask: 0.34,
  flicker: 0.08,
  humBar: 0.28,
  glare: 0.18,
};

export function lerpCrtSettings(
  from: CrtSettings,
  to: CrtSettings,
  t: number
): CrtSettings {
  const clamped = Math.max(0, Math.min(1, t));
  const lerp = (a: number, b: number) => a + (b - a) * clamped;
  return {
    curvature: lerp(from.curvature, to.curvature),
    cornerRadius: lerp(from.cornerRadius, to.cornerRadius),
    aberration: lerp(from.aberration, to.aberration),
    bloom: lerp(from.bloom, to.bloom),
    scanlineIntensity: lerp(from.scanlineIntensity, to.scanlineIntensity),
    scanlineCount: lerp(from.scanlineCount, to.scanlineCount),
    grain: lerp(from.grain, to.grain),
    vignette: lerp(from.vignette, to.vignette),
    phosphorMask: lerp(from.phosphorMask, to.phosphorMask),
    flicker: lerp(from.flicker, to.flicker),
    humBar: lerp(from.humBar, to.humBar),
    glare: lerp(from.glare, to.glare),
  };
}

export const CRT_VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

export const CRT_FRAGMENT_SHADER = `
precision highp float;

varying vec2 v_uv;

uniform sampler2D u_texture;
uniform vec2 u_resolution;
uniform float u_time;

uniform float u_curvature;
uniform float u_cornerRadius;
uniform float u_aberration;
uniform float u_bloom;
uniform float u_scanlineIntensity;
uniform float u_scanlineCount;
uniform float u_grain;
uniform float u_vignette;
uniform float u_phosphorMask;
uniform float u_flicker;
uniform float u_humBar;
uniform float u_glare;

// Optional TV channel-flip & power-on effects (defaults: 0, 0, 1, 0)
uniform float u_staticNoise;
uniform float u_verticalRoll;
uniform float u_powerOn;
uniform float u_hTear;

const float PI = 3.14159265359;

// Fast screen-space hash for phosphor & paper grain
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Barrel distortion: pushes center outward and pinches corners into a convex CRT tube
vec2 applyBarrelDistortion(vec2 uv, float k) {
  vec2 centered = uv * 2.0 - 1.0;
  // Smooth radial + corner pinch model pushing center outward & pinching corners
  float r2 = dot(centered, centered);
  vec2 warped = centered * (1.0 + k * r2 + (k * k) * 0.35 * r2 * r2);
  // Slight scale compensation so the tube fills the viewport nicely
  warped *= 1.0 - k * 0.16;
  return warped * 0.5 + 0.5;
}

// Signed distance to rounded rectangle for curved glass bezel cutout
float roundedBoxSDF(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec3 sampleTextureSafe(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec3(0.0);
  }
  return texture2D(u_texture, vec2(uv.x, 1.0 - uv.y)).rgb;
}

void main() {
  // 1. Barrel Distortion (stationary curved CRT glass coordinates)
  vec2 screenUV = applyBarrelDistortion(v_uv, u_curvature);

  // Curved glass bezel mask (stationary anti-aliased rounded corners)
  vec2 centered = screenUV * 2.0 - 1.0;
  float aspect = u_resolution.x / max(1.0, u_resolution.y);
  vec2 sdfPos = vec2(centered.x * aspect, centered.y);
  vec2 sdfBounds = vec2(aspect, 1.0);
  float dist = roundedBoxSDF(sdfPos, sdfBounds, u_cornerRadius * 2.0);
  float edgeAA = 0.006;
  float insideMask = 1.0 - smoothstep(-edgeAA, edgeAA, dist);

  // Dark bezel exterior with very subtle curved inner lip reflection
  if (insideMask <= 0.001) {
    float bezelGlow = exp(-max(dist, 0.0) * 42.0) * 0.06;
    gl_FragColor = vec4(vec3(0.02 + bezelGlow * 0.8, 0.02 + bezelGlow * 0.85, 0.025 + bezelGlow), 1.0);
    return;
  }

  vec2 uv = screenUV;

  // CRT Power-On tube collapse/expand (0 = off, 0..0.35 = horizontal beam, 0.35..1 = vertical expand)
  float power = clamp(u_powerOn, 0.0, 1.0);
  if (power < 0.999) {
    if (power <= 0.005) {
      gl_FragColor = vec4(0.015, 0.015, 0.02, 1.0);
      return;
    }
    float xExpand = smoothstep(0.0, 0.35, power);
    float yExpand = smoothstep(0.30, 1.0, power);
    vec2 pCentered = uv - 0.5;
    float halfW = max(0.004, 0.5 * xExpand);
    float halfH = max(0.0035, 0.5 * yExpand);
    if (abs(pCentered.x) > halfW || abs(pCentered.y) > halfH) {
      float beamGlow = exp(-abs(pCentered.y) * 90.0) * smoothstep(halfW + 0.06, halfW - 0.02, abs(pCentered.x)) * (1.0 - yExpand);
      gl_FragColor = vec4(vec3(0.015) + vec3(0.75, 0.9, 1.0) * beamGlow, 1.0);
      return;
    }
    uv = vec2(pCentered.x / (halfW * 2.0) + 0.5, pCentered.y / (halfH * 2.0) + 0.5);
  }

  // Horizontal tracking tear / glitch slice bands during channel zaps
  if (u_hTear > 0.001) {
    float band = floor(uv.y * 18.0);
    float bandNoise = hash12(vec2(band, floor(u_time * 32.0)));
    float tearAmt = (bandNoise - 0.5) * 0.14 * u_hTear;
    if (bandNoise > 0.62) {
      uv.x = fract(uv.x + tearAmt);
    }
  }

  // Vertical hold roll with analog blanking bar between frames
  float blankingBar = 0.0;
  if (abs(u_verticalRoll) > 0.0005) {
    float rolledY = fract(uv.y + u_verticalRoll);
    if (rolledY > 0.94 || rolledY < 0.03) {
      blankingBar = 1.0;
    }
    uv.y = rolledY;
  }

  // Subtle horizontal sync wobble when humBar is active
  if (u_humBar > 0.001) {
    float humPos = fract(u_time * 0.14);
    float humDist = abs(uv.y - humPos);
    float humBand = exp(-humDist * humDist * 160.0);
    uv.x += sin(uv.y * 90.0 + u_time * 24.0) * 0.0018 * humBand * u_humBar;
  }

  // 2. Chromatic Aberration & RGB Phosphor Bleed
  // Combine directional horizontal phosphor offset + radial lens aberration near edges
  vec2 fromCenter = uv - 0.5;
  float radialDist = length(fromCenter);
  vec2 pixelStep = 1.0 / max(u_resolution, vec2(1.0));
  vec2 dirOffset = vec2(pixelStep.x * 2.4, pixelStep.y * 0.5) * u_aberration;
  vec2 radOffset = fromCenter * radialDist * 0.024 * u_aberration;
  vec2 chromaOffset = dirOffset + radOffset;

  // Offset warm (R) slightly right/outward and cool (B) slightly left/inward
  float r = sampleTextureSafe(uv + chromaOffset).r;
  float g = sampleTextureSafe(uv).g;
  float b = sampleTextureSafe(uv - chromaOffset).b;
  vec3 color = vec3(r, g, b);

  // 3. Directional RGB Phosphor Halo / Bloom (warm orange right halo, cool blue left halo)
  if (u_bloom > 0.001) {
    vec3 warmHalo = vec3(0.0);
    vec3 coolHalo = vec3(0.0);
    for (int i = 1; i <= 4; i++) {
      float fi = float(i);
      float weight = (5.0 - fi) / 10.0;
      vec2 stepX = vec2(pixelStep.x * fi * 3.2 * (0.4 + u_aberration), 0.0);
      vec2 stepY = vec2(0.0, pixelStep.y * fi * 2.2);

      vec3 sRight = sampleTextureSafe(uv + stepX) + sampleTextureSafe(uv + stepX + stepY) * 0.5 + sampleTextureSafe(uv + stepX - stepY) * 0.5;
      vec3 sLeft  = sampleTextureSafe(uv - stepX) + sampleTextureSafe(uv - stepX + stepY) * 0.5 + sampleTextureSafe(uv - stepX - stepY) * 0.5;

      warmHalo += (sRight / 2.0) * weight;
      coolHalo += (sLeft / 2.0) * weight;
    }
    // Threshold bright areas so halos wrap bright text ("02") and portrait rims
    vec3 warmBright = max(warmHalo - 0.35, 0.0);
    vec3 coolBright = max(coolHalo - 0.35, 0.0);
    vec3 haloColor =
      warmBright * vec3(1.05, 0.48, 0.14) * 0.52 +
      coolBright * vec3(0.18, 0.58, 1.12) * 0.52;
    color += haloColor * u_bloom;
  }

  // 4. Horizontal Scanlines (electron beam trace)
  if (u_scanlineIntensity > 0.001) {
    float scanWave = sin(screenUV.y * u_scanlineCount * PI * 2.0);
    // Brighter pixels bloom slightly across scanlines like real CRT phosphors
    float luma = dot(color, vec3(0.299, 0.587, 0.114));
    float scanFactor = 1.0 - u_scanlineIntensity * (0.5 - 0.5 * scanWave) * (1.0 - luma * 0.35);
    color *= scanFactor;
  }

  // 5. Aperture Grille / RGB Phosphor Triad Mask
  if (u_phosphorMask > 0.001) {
    float subpixel = mod(gl_FragCoord.x, 3.0);
    vec3 mask = vec3(1.0 - u_phosphorMask);
    if (subpixel < 1.0) {
      mask.r = 1.0 + u_phosphorMask * 0.35;
    } else if (subpixel < 2.0) {
      mask.g = 1.0 + u_phosphorMask * 0.35;
    } else {
      mask.b = 1.0 + u_phosphorMask * 0.35;
    }
    color *= mask;
  }

  // 6. Rolling Broadcast Hum Bar
  if (u_humBar > 0.001) {
    float humPos = fract(u_time * 0.14);
    float dHum = min(abs(uv.y - humPos), 1.0 - abs(uv.y - humPos));
    float bar = exp(-dHum * dHum * 140.0);
    color += vec3(bar * u_humBar * 0.22);
  }

  // 7. Static Paper / Phosphor Grain (fine animated + subtle fixed paper texture)
  if (u_grain > 0.001) {
    float staticPaper = hash12(floor(uv * u_resolution * 0.75)) - 0.5;
    float liveGrain = hash12(gl_FragCoord.xy + fract(u_time * 47.0) * 913.7) - 0.5;
    float combinedGrain = mix(liveGrain, staticPaper, 0.38);
    color += vec3(combinedGrain) * u_grain;
  }

  // 7b. Analog TV Channel-Switch Static Snow & VBI Blanking Bar
  if (blankingBar > 0.5) {
    color *= 0.06;
  }
  if (u_staticNoise > 0.001) {
    vec2 snowCell = floor(uv * vec2(320.0, 200.0));
    float snow = hash12(snowCell + fract(u_time * 63.0) * 517.3);
    // Slight horizontal static streaks
    float streak = hash12(vec2(floor(uv.y * 140.0), floor(u_time * 48.0)));
    float snowVal = mix(snow, streak, 0.24);
    vec3 snowCol = vec3(snowVal * 0.96, snowVal * 0.98, snowVal * 1.02);
    color = mix(color, snowCol, clamp(u_staticNoise, 0.0, 1.0));
  }
  // Power-on bright flash while expanding
  if (power < 0.999) {
    float flash = (1.0 - smoothstep(0.35, 0.92, power)) * 0.75;
    color += vec3(0.85, 0.94, 1.0) * flash;
  }

  // 8. Micro-Flicker
  if (u_flicker > 0.001) {
    float wave = sin(u_time * 58.0) * 0.5 + sin(u_time * 13.7) * 0.5;
    color *= 1.0 + wave * u_flicker;
  }

  // 9. Curved Glass Reflection / Glare
  if (u_glare > 0.001) {
    vec2 glarePos = screenUV - vec2(0.28, 0.18);
    float spec = exp(-dot(glarePos * vec2(1.4, 2.6), glarePos * vec2(1.4, 2.6)) * 5.5);
    color += vec3(0.85, 0.92, 1.0) * spec * u_glare * 0.45;
  }

  // 10. Soft Radial Vignette darkening the curved corners
  if (u_vignette > 0.001) {
    vec2 vigUV = screenUV * (1.0 - screenUV.yx);
    float vig = vigUV.x * vigUV.y * 16.0;
    vig = clamp(pow(max(vig, 0.0), 0.25 + u_vignette * 0.42), 0.0, 1.0);
    color *= mix(1.0, vig, u_vignette);
  }

  // Subtle inner edge shadow right along the curved glass bezel (disabled in raw bypass)
  float bezelStrength = clamp((u_curvature + u_cornerRadius) * 4.0, 0.0, 1.0);
  float innerRim = smoothstep(0.0, 0.045, -dist);
  color *= mix(1.0, mix(0.45, 1.0, innerRim), bezelStrength);

  // Composite inside tube over dark bezel
  vec3 bezelColor = vec3(0.02, 0.02, 0.025);
  color = mix(bezelColor, clamp(color, 0.0, 1.0), insideMask);

  gl_FragColor = vec4(color, 1.0);
}
`;
