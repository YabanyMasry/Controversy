import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CrtSettings, OuterBezelStyle } from './crtShader';

interface CrtDomWrapperProps {
  settings: CrtSettings;
  enableSvgBarrel?: boolean;
  bypass?: boolean;
  /** When true, fills the entire viewport edge-to-edge with no outer box/bezel */
  fullscreen?: boolean;
  /** Controls opacity of the DOM RGB/bloom/scanline/grain/vignette pass (0..1) while keeping barrel distortion + curved bezel active */
  opticalOpacity?: number;
  /** Visual styling of the outer area outside the curved CRT glass bubble */
  outerBezelStyle?: OuterBezelStyle;
  /** Smoothly darkens & feathers the curved CRT edges so they melt seamlessly into dark backgrounds */
  blendEdgesToDark?: boolean;
  children: ReactNode;
}

/**
 * Shared convex barrel distortion factor matching crtShader.ts's radial (r^2 + r^4) bow.
 * Used identically by BOTH the GPU SVG <feDisplacementMap> and the matte curved bezel canvas
 * so the inner warped glass and outer clean bezel align pixel-for-pixel.
 */
const BARREL_K_RATIO = 0.58;

function barrelDeltaFactor(r2: number): number {
  return r2 * (1 + 0.14 * r2) - 0.28;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function roundedBoxSDF(
  px: number,
  py: number,
  bx: number,
  by: number,
  r: number
): number {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const outX = Math.max(qx, 0);
  const outY = Math.max(qy, 0);
  return Math.hypot(outX, outY) + Math.min(Math.max(qx, qy), 0) - r;
}

const displacementMapCache = new Map<number, string>();

/**
 * Generates a cached 512x512 aspect-calibrated unit RG displacement map PNG data URI
 * for GPU-accelerated SVG <feDisplacementMap>.
 * High 512x512 resolution keeps curved pixel-art borders crisp on 1080p/4K displays.
 * Because the map encodes pure unit geometry independent of curvature, animating
 * `settings.curvature` at 60fps only updates the numeric SVG `scale` attribute!
 */
function getBarrelDisplacementMap(aspectRatio: number): string {
  if (typeof document === 'undefined') return '';
  const key = Math.round(Math.max(0.4, Math.min(3.5, aspectRatio)) * 50) / 50;
  const existing = displacementMapCache.get(key);
  if (existing !== undefined) return existing;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(size, size);
  const data = img.data;
  const xAspectScale = key >= 1 ? 1 : key;
  const yAspectScale = key >= 1 ? 1 / key : 1;

  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const r2 = nx * nx + ny * ny;
      const f = barrelDeltaFactor(r2) / 2.5;
      const dx = Math.max(-1, Math.min(1, nx * xAspectScale * f));
      const dy = Math.max(-1, Math.min(1, ny * yAspectScale * f));

      const r = Math.max(0, Math.min(255, Math.round(127.5 + dx * 127.5)));
      const g = Math.max(0, Math.min(255, Math.round(127.5 + dy * 127.5)));

      const idx = (y * size + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const url = canvas.toDataURL('image/png');
  displacementMapCache.set(key, url);
  return url;
}

/**
 * Traces the exact zero-contour of the curved CRT tube silhouette (roundedBoxSDF = 0 under
 * barrelDeltaFactor) into razor-sharp, infinite-resolution vector SVG paths (~0.04ms compute).
 * Eliminates stretched-canvas blur completely at 1080p/1440p/4K!
 */
function buildCurvedBezelPaths(
  w: number,
  h: number,
  curvature: number,
  cornerRadius: number
): { innerPath: string; outerCutoutPath: string; bezelStrength: number } | null {
  const kEff = curvature * BARREL_K_RATIO;
  if (kEff <= 0.001 && cornerRadius <= 0.001) return null;

  const safeAspect = Math.max(0.4, Math.min(3.5, w / Math.max(1, h)));
  const rCorner = cornerRadius * 2.0;
  const segments = 280;
  const pts: string[] = [];

  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);

    let lo = 0;
    let hi = 1.55;
    for (let iter = 0; iter < 16; iter++) {
      const mid = (lo + hi) * 0.5;
      const nx = mid * ca;
      const ny = mid * sa;
      const mult = 1 + kEff * barrelDeltaFactor(nx * nx + ny * ny);
      const d = roundedBoxSDF(
        nx * mult * safeAspect,
        ny * mult,
        safeAspect,
        1.0,
        rCorner
      );
      if (d < 0) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const r = (lo + hi) * 0.5;
    const px = Math.max(0, Math.min(w, (r * ca * 0.5 + 0.5) * w));
    const py = Math.max(0, Math.min(h, (r * sa * 0.5 + 0.5) * h));
    pts.push(`${i === 0 ? 'M' : 'L'}${px.toFixed(1)} ${py.toFixed(1)}`);
  }

  const innerPath = `${pts.join(' ')} Z`;
  const outerCutoutPath = `M-2 -2 H${w + 2} V${h + 2} H-2 Z ${innerPath}`;
  const bezelStrength = clamp01((curvature + cornerRadius) * 4.0);
  return { innerPath, outerCutoutPath, bezelStrength };
}

export function CrtDomWrapper({
  settings,
  enableSvgBarrel = true,
  bypass = false,
  fullscreen = false,
  opticalOpacity = 1,
  outerBezelStyle = 'void',
  blendEdgesToDark = false,
  children,
}: CrtDomWrapperProps) {
  const rawId = useId();
  const cleanId = rawId.replace(/:/g, '');
  const filterId = `crt-dom-pipeline-${cleanId}`;
  const noiseId = `crt-dom-noise-${cleanId}`;
  const bezelGradId = `crt-bezel-grad-${cleanId}`;
  const woodPatId = `crt-wood-pat-${cleanId}`;
  const ambiGlowId = `crt-ambi-glow-${cleanId}`;
  const edgeBlendId = `crt-edge-blend-${cleanId}`;
  const outerClipId = `crt-outer-clip-${cleanId}`;
  const innerClipId = `crt-inner-clip-${cleanId}`;

  const screenRef = useRef<HTMLDivElement | null>(null);

  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>(() => {
    if (fullscreen && typeof window !== 'undefined') {
      return {
        w: Math.max(320, window.innerWidth),
        h: Math.max(240, window.innerHeight),
      };
    }
    return { w: 780, h: 520 };
  });

  useEffect(() => {
    const el = screenRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(320, Math.round(el.clientWidth || 780));
      const h = Math.max(240, Math.round(el.clientHeight || 520));
      setBoxSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [fullscreen]);

  const aspect = boxSize.w / Math.max(1, boxSize.h);
  const effectiveOptOpacity = clamp01(opticalOpacity);

  const barrelActive = !bypass && enableSvgBarrel && settings.curvature > 0.005;
  const chromaShiftPx =
    !bypass && effectiveOptOpacity > 0.02 && settings.aberration > 0.02
      ? Number((settings.aberration * 2.4 * effectiveOptOpacity).toFixed(2))
      : 0;
  const chromaActive = chromaShiftPx > 0.08;

  const bloomGain =
    !bypass && effectiveOptOpacity > 0.02 && settings.bloom > 0.04
      ? Number((settings.bloom * 0.58 * effectiveOptOpacity).toFixed(3))
      : 0;
  const bloomActive = bloomGain > 0.02;
  const bloomBlurX = Number((2.2 + settings.bloom * 3.8).toFixed(2));
  const bloomBlurY = Number((1.4 + settings.bloom * 2.2).toFixed(2));
  const haloOffsetPx = Number((1.6 + settings.aberration * 3.2).toFixed(2));

  const displacementMapUrl = useMemo(
    () => (barrelActive ? getBarrelDisplacementMap(aspect) : ''),
    [barrelActive, aspect]
  );

  // Explicit pixel scale calibrated to boxSize so X and Y barrel distortion match crtShader.ts!
  const majorDim = Math.max(boxSize.w, boxSize.h);
  const barrelScale = barrelActive
    ? Math.min(2600, Math.round(majorDim * 2.5 * settings.curvature * BARREL_K_RATIO))
    : 0;

  const anySvgFilterActive = chromaActive || bloomActive || barrelActive;

  // Compute razor-sharp vector SVG curved bezel cutout matching the exact barrel warp
  const effectiveCurvature = !bypass && enableSvgBarrel ? settings.curvature : 0;
  const effectiveCornerRadius = !bypass ? settings.cornerRadius : 0;

  const bezelPaths = useMemo(
    () =>
      buildCurvedBezelPaths(
        boxSize.w,
        boxSize.h,
        effectiveCurvature,
        effectiveCornerRadius
      ),
    [boxSize.w, boxSize.h, effectiveCurvature, effectiveCornerRadius]
  );

  // Keep scanlines >= 3px when curved so GPU displacement bends them cleanly without moire
  const rawScanStep = Math.round(boxSize.h / Math.max(120, settings.scanlineCount));
  const scanlineStep = Math.max(barrelActive ? 3 : 2, rawScanStep);

  // Wire up SVG filter graph stage names cleanly depending on which stages are active
  const postChromaId = chromaActive ? 'aberrated' : 'SourceGraphic';
  const postBloomId = bloomActive ? 'bloomed' : postChromaId;

  return (
    <div className={fullscreen ? 'crt-dom-fullscreen-root' : 'crt-dom-bezel'}>
      {/* GPU SVG Pixel-Shader Filter Pipeline (explicit pixel userSpaceOnUse avoids Chromium 0x0 feImage bug!) */}
      <svg
        width={boxSize.w}
        height={boxSize.h}
        viewBox={`0 0 ${boxSize.w} ${boxSize.h}`}
        style={{
          position: 'absolute',
          width: 0,
          height: 0,
          overflow: 'hidden',
          pointerEvents: 'none',
        }}
        aria-hidden="true"
      >
        <defs>
          {anySvgFilterActive && (
            <filter
              id={filterId}
              filterUnits="userSpaceOnUse"
              primitiveUnits="userSpaceOnUse"
              x={0}
              y={0}
              width={boxSize.w}
              height={boxSize.h}
              colorInterpolationFilters="sRGB"
            >
              {/* Stage 1: True Per-Pixel RGB Chromatic Aberration (plaques, borders, icons & text) */}
              {chromaActive && (
                <>
                  <feColorMatrix
                    in="SourceGraphic"
                    type="matrix"
                    values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
                    result="chR"
                  />
                  <feOffset in="chR" dx={chromaShiftPx} dy={0} result="chRShift" />

                  <feColorMatrix
                    in="SourceGraphic"
                    type="matrix"
                    values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
                    result="chG"
                  />

                  <feColorMatrix
                    in="SourceGraphic"
                    type="matrix"
                    values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
                    result="chB"
                  />
                  <feOffset in="chB" dx={-chromaShiftPx} dy={0} result="chBShift" />

                  <feComposite
                    in="chRShift"
                    in2="chG"
                    operator="arithmetic"
                    k1={0}
                    k2={1}
                    k3={1}
                    k4={0}
                    result="chRG"
                  />
                  <feComposite
                    in="chRG"
                    in2="chBShift"
                    operator="arithmetic"
                    k1={0}
                    k2={1}
                    k3={1}
                    k4={0}
                    result="aberrated"
                  />
                </>
              )}

              {/* Stage 2: True Per-Pixel Directional Orange / Blue Phosphor Bloom Halo */}
              {bloomActive && (
                <>
                  <feComponentTransfer in={postChromaId} result="bright">
                    <feFuncR type="linear" slope={1.35} intercept={-0.32} />
                    <feFuncG type="linear" slope={1.35} intercept={-0.32} />
                    <feFuncB type="linear" slope={1.35} intercept={-0.32} />
                  </feComponentTransfer>
                  <feGaussianBlur
                    in="bright"
                    stdDeviation={`${bloomBlurX} ${bloomBlurY}`}
                    result="blurred"
                  />
                  <feColorMatrix
                    in="blurred"
                    type="matrix"
                    values="1.0 0.1 0 0 0  0.38 0.18 0 0 0  0.06 0 0.05 0 0  0 0 0 1 0"
                    result="warmGlow"
                  />
                  <feOffset in="warmGlow" dx={haloOffsetPx} dy={0} result="warmGlowShift" />

                  <feColorMatrix
                    in="blurred"
                    type="matrix"
                    values="0.12 0 0 0 0  0 0.42 0.16 0 0  0 0.18 1.0 0 0  0 0 0 1 0"
                    result="coolGlow"
                  />
                  <feOffset in="coolGlow" dx={-haloOffsetPx} dy={0} result="coolGlowShift" />

                  <feComposite
                    in="warmGlowShift"
                    in2="coolGlowShift"
                    operator="arithmetic"
                    k1={0}
                    k2={1}
                    k3={1}
                    k4={0}
                    result="haloSum"
                  />
                  <feComposite
                    in={postChromaId}
                    in2="haloSum"
                    operator="arithmetic"
                    k1={0}
                    k2={1}
                    k3={bloomGain}
                    k4={0}
                    result="bloomed"
                  />
                </>
              )}

              {/* Stage 3: True Per-Pixel Convex Barrel Distortion (warps HTML + scanlines together!) */}
              {barrelActive && displacementMapUrl && (
                <>
                  <feImage
                    href={displacementMapUrl}
                    result="barrelMap"
                    preserveAspectRatio="none"
                    x={0}
                    y={0}
                    width={boxSize.w}
                    height={boxSize.h}
                  />
                  <feDisplacementMap
                    in={postBloomId}
                    in2="barrelMap"
                    scale={barrelScale}
                    xChannelSelector="R"
                    yChannelSelector="G"
                  />
                </>
              )}
            </filter>
          )}
          <filter id={noiseId}>
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.85"
              numOctaves="2"
              stitchTiles="stitch"
            />
          </filter>
        </defs>
      </svg>

      <div
        ref={screenRef}
        className={`crt-dom-screen${fullscreen ? ' is-fullscreen' : ''}`}
      >
        {/* EVERYTHING inside the CRT tube (live HTML game + scanlines + grain + hum bar + glare + vignette)
            passes through the single unified GPU filter pipeline so scanlines & UI bend together! */}
        <div
          className="crt-dom-content"
          style={{
            filter: anySvgFilterActive ? `url(#${filterId})` : undefined,
          }}
        >
          {children}

          {!bypass && effectiveOptOpacity > 0.005 && (
            <div
              className="crt-dom-layer"
              style={{ opacity: effectiveOptOpacity }}
            >
              {/* Horizontal scanlines + RGB aperture grille (bends with barrel distortion!) */}
              <div
                className="crt-dom-layer"
                style={{
                  backgroundImage: `repeating-linear-gradient(
                    to bottom,
                    rgba(0, 0, 0, 0) 0px,
                    rgba(0, 0, 0, 0) ${Math.max(1, scanlineStep - 1)}px,
                    rgba(0, 0, 0, ${(settings.scanlineIntensity * 0.58).toFixed(3)}) ${scanlineStep}px
                  ), repeating-linear-gradient(
                    to right,
                    rgba(255, 0, 0, ${(settings.phosphorMask * 0.14).toFixed(3)}) 0px,
                    rgba(0, 255, 0, ${(settings.phosphorMask * 0.14).toFixed(3)}) 1px,
                    rgba(0, 128, 255, ${(settings.phosphorMask * 0.14).toFixed(3)}) 2px
                  )`,
                }}
              />

              {/* Static Paper / Phosphor Grain */}
              {settings.grain > 0.005 && (
                <div
                  className="crt-dom-layer crt-dom-grain"
                  style={{
                    opacity: Math.min(0.55, settings.grain * 1.9),
                    filter: `url(#${noiseId})`,
                  }}
                />
              )}

              {/* Rolling Broadcast Hum Bar */}
              {settings.humBar > 0.005 && (
                <div
                  className="crt-dom-layer crt-dom-humbar"
                  style={{
                    opacity: Math.min(0.85, settings.humBar * 2.2),
                  }}
                />
              )}

              {/* Subtle 60Hz CRT Phosphor Micro-Flicker */}
              {settings.flicker > 0.005 && (
                <div
                  className="crt-dom-layer crt-dom-flicker"
                  style={{
                    opacity: Math.min(0.22, settings.flicker * 1.5),
                  }}
                />
              )}

              {/* Curved glass specular reflection */}
              {settings.glare > 0.005 && (
                <div
                  className="crt-dom-layer"
                  style={{
                    background: `radial-gradient(ellipse at 28% 18%, rgba(220, 238, 255, ${(
                      settings.glare * 0.45
                    ).toFixed(3)}) 0%, rgba(220, 238, 255, 0) 48%)`,
                  }}
                />
              )}

              {/* Soft Radial Corner Vignette inside the glass tube */}
              <div
                className="crt-dom-layer"
                style={{
                  background: `radial-gradient(ellipse at center, rgba(0, 0, 0, 0) 48%, rgba(0, 0, 0, ${(
                    settings.vignette * 0.85
                  ).toFixed(3)}) 100%)`,
                }}
              />
            </div>
          )}
        </div>

        {/* Razor-sharp Vector SVG Curved CRT Surround & Edge Blend Mask (infinite resolution at 1080p/4K) */}
        {bezelPaths && (
          <svg
            className="crt-dom-bezel-mask"
            viewBox={`0 0 ${boxSize.w} ${boxSize.h}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              {/* Clips effects strictly inside the curved glass tube */}
              <clipPath id={innerClipId}>
                <path d={bezelPaths.innerPath} />
              </clipPath>
              {/* Clips outer surround art strictly outside the curved glass tube */}
              <clipPath id={outerClipId} clipRule="evenodd">
                <path d={bezelPaths.outerCutoutPath} fillRule="evenodd" />
              </clipPath>

              {/* Soft Gaussian feather for "Blend CRT Edges to Dark" */}
              <filter id={edgeBlendId} x="-15%" y="-15%" width="130%" height="130%">
                <feGaussianBlur stdDeviation="24" />
              </filter>

              {/* Soft outer spill blur for Phosphor Ambilight */}
              <filter id={ambiGlowId} x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="34" />
              </filter>

              {/* 80s Sony Trinitron Charcoal Metallic Casing */}
              <linearGradient id={bezelGradId} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#1b1d25" />
                <stop offset="48%" stopColor="#0e1015" />
                <stop offset="100%" stopColor="#07080b" />
              </linearGradient>

              {/* 70s Vintage Walnut Woodgrain TV Cabinet Pattern */}
              <pattern
                id={woodPatId}
                width="160"
                height="48"
                patternUnits="userSpaceOnUse"
              >
                <rect width="160" height="48" fill="#2c180c" />
                <path
                  d="M0 8 Q40 4 80 9 T160 7 M0 20 Q45 24 90 18 T160 21 M0 34 Q35 30 75 35 T160 32 M0 44 Q50 47 100 42 T160 45"
                  fill="none"
                  stroke="#3f2312"
                  strokeWidth="3.5"
                />
                <path
                  d="M0 14 Q55 11 110 15 T160 13 M0 27 Q30 31 85 26 T160 28 M0 40 Q60 37 120 41 T160 39"
                  fill="none"
                  stroke="#1c0e06"
                  strokeWidth="2"
                  opacity="0.7"
                />
              </pattern>
            </defs>

            {/* INNER GLASS EDGE SHADOWS / DARK BLEND (clipped strictly inside curved glass) */}
            <g clipPath={`url(#${innerClipId})`}>
              {blendEdgesToDark ? (
                <>
                  {/* Deep feathered pure-black vignette melting the CRT perimeter seamlessly into darkness */}
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="#000000"
                    strokeWidth={Math.round(Math.min(boxSize.w, boxSize.h) * 0.14)}
                    filter={`url(#${edgeBlendId})`}
                  />
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="#000000"
                    strokeWidth={18}
                  />
                </>
              ) : (
                <>
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke={`rgba(0, 0, 0, ${(0.22 * bezelPaths.bezelStrength).toFixed(3)})`}
                    strokeWidth={20}
                  />
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke={`rgba(0, 0, 0, ${(0.48 * bezelPaths.bezelStrength).toFixed(3)})`}
                    strokeWidth={7}
                  />
                </>
              )}
            </g>

            {/* OUTER SURROUND OUTSIDE THE CURVED CRT BUBBLE */}
            <g clipPath={`url(#${outerClipId})`}>
              {outerBezelStyle === 'void' && (
                <rect x={-2} y={-2} width={boxSize.w + 4} height={boxSize.h + 4} fill="#000000" />
              )}

              {outerBezelStyle === 'trinitron' && (
                <>
                  <rect
                    x={-2}
                    y={-2}
                    width={boxSize.w + 4}
                    height={boxSize.h + 4}
                    fill={`url(#${bezelGradId})`}
                  />
                  {/* Subtle recessed molded plastic collar hugging the glass */}
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="#050608"
                    strokeWidth={26}
                  />
                  {/* Classic tiny red Sony standby/power LED in bottom-right casing */}
                  <circle
                    cx={boxSize.w - 32}
                    cy={boxSize.h - 20}
                    r={7}
                    fill="rgba(239, 68, 68, 0.28)"
                  />
                  <circle
                    cx={boxSize.w - 32}
                    cy={boxSize.h - 20}
                    r={2.6}
                    fill="#ef4444"
                  />
                </>
              )}

              {outerBezelStyle === 'woodgrain' && (
                <>
                  <rect
                    x={-2}
                    y={-2}
                    width={boxSize.w + 4}
                    height={boxSize.h + 4}
                    fill={`url(#${woodPatId})`}
                  />
                  {/* Dark walnut vignette darkening outer corners */}
                  <rect
                    x={-2}
                    y={-2}
                    width={boxSize.w + 4}
                    height={boxSize.h + 4}
                    fill="rgba(0, 0, 0, 0.34)"
                  />
                  {/* Recessed matte black inner TV plastic bezel collar */}
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="#0b0908"
                    strokeWidth={34}
                  />
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="rgba(255, 214, 165, 0.14)"
                    strokeWidth={38}
                  />
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="#090807"
                    strokeWidth={32}
                  />
                </>
              )}

              {outerBezelStyle === 'arcade' && (
                <>
                  <rect
                    x={-2}
                    y={-2}
                    width={boxSize.w + 4}
                    height={boxSize.h + 4}
                    fill="#040714"
                  />
                  {/* Subtle glowing cobalt & gold arcade cabinet marquee pinstripe framing */}
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="rgba(60, 188, 254, 0.16)"
                    strokeWidth={30}
                    filter={`url(#${ambiGlowId})`}
                  />
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="#1e3a8a"
                    strokeWidth={18}
                  />
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="#f8b800"
                    strokeWidth={12}
                    opacity={0.45}
                  />
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="#050714"
                    strokeWidth={8}
                  />
                </>
              )}

              {outerBezelStyle === 'ambilight' && (
                <>
                  <rect
                    x={-2}
                    y={-2}
                    width={boxSize.w + 4}
                    height={boxSize.h + 4}
                    fill="#020306"
                  />
                  {/* Soft atmospheric late-night cobalt & amber phosphor bounce onto the dark room */}
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="rgba(56, 152, 255, 0.42)"
                    strokeWidth={54}
                    filter={`url(#${ambiGlowId})`}
                  />
                  <path
                    d={bezelPaths.innerPath}
                    fill="none"
                    stroke="rgba(248, 168, 48, 0.22)"
                    strokeWidth={24}
                    filter={`url(#${ambiGlowId})`}
                  />
                </>
              )}
            </g>

            {/* Crisp glass lip catchlight along the curved rim (suppressed when blending edges to dark!) */}
            {!blendEdgesToDark && (
              <path
                d={bezelPaths.innerPath}
                fill="none"
                stroke={
                  outerBezelStyle === 'void'
                    ? `rgba(215, 232, 255, ${(0.045 * bezelPaths.bezelStrength).toFixed(3)})`
                    : `rgba(215, 232, 255, ${(0.1 * bezelPaths.bezelStrength).toFixed(3)})`
                }
                strokeWidth={1.5}
              />
            )}
          </svg>
        )}
      </div>
    </div>
  );
}
