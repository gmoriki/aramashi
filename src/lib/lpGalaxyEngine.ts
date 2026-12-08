import { CAMPUS_GEOMETRY, type CampusPrimitive } from './lpCampusGeometry';

export interface LpGalaxyController {
  setAssembled: (assembled: boolean) => void;
  destroy: () => void;
}

export const LOGICAL_W = 540;
export const LOGICAL_H = 236;
export const INITIAL_SIM_TIME = 24.0;

const OFFSET_X = 10;
const OFFSET_Y = 10;
const CX = LOGICAL_W / 2;
const CY = LOGICAL_H / 2;

// Strictly anchored to aramashi palette: star-white, evergreen mint, ginkgo amber, warm ivory core
const COLORS = ['#e7eeea', '#5cc498', '#f59e0b', '#f5ecdb'] as const;
const SHADE_COLORS = ['#8ea398', '#267856', '#b36604', '#bfb198'] as const;

// 3D inclined disk projection: ~60° tilt keeps all 360° rotation phases cleanly inside 540x236
const TILT = (60.0 * Math.PI) / 180;
const COS_TILT = Math.cos(TILT);
const SIN_TILT = Math.sin(TILT);
const ROLL = (-10.5 * Math.PI) / 180;
const COS_ROLL = Math.cos(ROLL);
const SIN_ROLL = Math.sin(ROLL);
const PERSP_D = 820;

// Stationary density-wave parameters: pattern rotates gently while voxel stars continuously circulate faster
const OMEGA_P = 0.085; // ~74s per pattern revolution
const WIND = 2.55; // logarithmic spiral winding
const SQUIRCLE_P = 3.8; // subtle architectural angularity in orbital geometry

const CONVERGE_DURATION = 1.05; // seconds (0 -> 1)
const DISPERSE_DURATION = 0.88; // seconds (1 -> 0)

// Idle galaxy rotation is ultra-slow (~74s/rev); 30fps looks visually identical while halving CPU/GPU work.
// Morph transitions (0 < masterT < 1) run uncapped at native 60fps+.
const IDLE_FRAME_INTERVAL_MS = 1000 / 30;

// Precomputed LUT for squircleRadius over [0, PI/2)
const SQUIRCLE_LUT_BITS = 9;
const SQUIRCLE_LUT_SIZE = 1 << SQUIRCLE_LUT_BITS; // 512
const SQUIRCLE_LUT_MASK = SQUIRCLE_LUT_SIZE - 1;
const HALF_PI = Math.PI * 0.5;
const INV_HALF_PI_LUT = SQUIRCLE_LUT_SIZE / HALF_PI;
const SQUIRCLE_LUT = new Float32Array(SQUIRCLE_LUT_SIZE);
for (let i = 0; i < SQUIRCLE_LUT_SIZE; i++) {
  const a = (i / SQUIRCLE_LUT_SIZE) * HALF_PI;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  SQUIRCLE_LUT[i] = Math.pow(Math.pow(c, SQUIRCLE_P) + Math.pow(s, SQUIRCLE_P), -1 / SQUIRCLE_P) * 0.94;
}

function squircleRadiusFast(theta: number): number {
  const a = theta + Math.PI * 0.25;
  const idx = ((Math.floor(a * INV_HALF_PI_LUT) % SQUIRCLE_LUT_SIZE) + SQUIRCLE_LUT_SIZE) & SQUIRCLE_LUT_MASK;
  return SQUIRCLE_LUT[idx];
}

type OrbitKind = 'bulge' | 'arm-core' | 'arm-soft' | 'halo';
// 0=crisp micro-square, 1=beacon block (square aura + 4-way pixel glint), 2=hollow wire voxel, 3=beveled 2-tone block
type BlockStyle = 0 | 1 | 2 | 3;

interface OrbitParams {
  r: number;
  phi0: number;
  omega: number;
  jam1: number;
  jam2: number;
  radBreath: number;
  inArms: boolean;
  angleJitter: number;
  zOff: number;
  colIdx: 0 | 1 | 2 | 3;
  twSpeed: number;
  twPhase: number;
  armBaseR: number;
  sqEnv: number;
}

interface ArchItem extends OrbitParams {
  archColIdx: 0 | 1 | 2;
  kind: 0 | 1 | 2;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  rx: number;
  ry: number;
  rw: number;
  rh: number;
  tx: number;
  ty: number;
  len: number;
  angle: number;
  sw: number;
  opacity: number;
  dashed: 0 | 1;
  beacon: 0 | 1;
  size: number;
  bStyle: BlockStyle;
  baseAlpha: number;
  startT: number;
  spanT: number;
  rot0: number;
  swirlAmp: number;
}

interface DustBlock extends OrbitParams {
  size: number;
  bStyle: BlockStyle;
  baseAlpha: number;
  fadeStart: number;
  fadeSpan: number;
}

interface GalaxyModel {
  archItems: ArchItem[];
  dustBlocks: DustBlock[];
}

// Reusable zero-allocation output slot for evalOrbit
const orbOut = {
  x: 0,
  y: 0,
  tx: 0,
  ty: 0,
  persp: 1,
  alpha: 0,
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function easeInOutCubic(t: number): number {
  if (t < 0.5) return 4 * t * t * t;
  const k = -2 * t + 2;
  return 1 - k * k * k * 0.5;
}

function evalOrbitInto(p: OrbitParams & { baseAlpha: number }, t: number, omPt: number, sqShift: number): void {
  const phi = p.phi0 + p.omega * t;
  const armA = omPt - p.armBaseR;
  const delta = phi - armA;

  const d1 = delta - p.jam1 * Math.sin(2 * delta);
  const d2 = d1 - p.jam2 * Math.sin(2 * d1);
  const theta = armA + d2 + p.angleJitter;

  const armPresence = Math.max(0, Math.cos(2 * d2));
  const sqScale = 1 + (squircleRadiusFast(theta - sqShift) - 1) * p.sqEnv;
  const rEff = p.r * sqScale * (1 + p.radBreath * Math.cos(2 * delta));

  const cosTh = Math.cos(theta);
  const sinTh = Math.sin(theta);
  const X = rEff * cosTh;
  const Y = rEff * sinTh;
  const Z = p.zOff;

  const y1 = Y * COS_TILT - Z * SIN_TILT;
  const z1 = Y * SIN_TILT + Z * COS_TILT;

  const x2 = X * COS_ROLL - y1 * SIN_ROLL;
  const y2 = X * SIN_ROLL + y1 * COS_ROLL;

  const persp = PERSP_D / (PERSP_D - z1);
  orbOut.x = CX + x2 * persp;
  orbOut.y = CY + y2 * persp;

  const txL = -sinTh;
  const ty1 = cosTh * COS_TILT;
  orbOut.tx = txL * COS_ROLL - ty1 * SIN_ROLL;
  orbOut.ty = txL * SIN_ROLL + ty1 * COS_ROLL;
  orbOut.persp = persp;

  const armPow = armPresence > 0 ? armPresence * Math.sqrt(Math.sqrt(armPresence)) : 0;
  const armBoost = p.inArms ? 0.42 + 0.84 * armPow : 1.0;
  const depthAlpha = clamp(0.74 + (z1 / 215) * 0.3, 0.48, 1.12);
  const twinkle = 0.86 + 0.14 * Math.sin(t * p.twSpeed + p.twPhase);

  orbOut.alpha = clamp(p.baseAlpha * armBoost * depthAlpha * twinkle, 0.03, 1.0);
}

let cachedModel: GalaxyModel | null = null;

function getGalaxyModel(): GalaxyModel {
  if (cachedModel) return cachedModel;

  const rand = mulberry32(20261205);
  const randNorm = (): number => {
    let u = 0;
    let v = 0;
    while (u === 0) u = rand();
    while (v === 0) v = rand();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  };

  function makeOrbitParams(
    r: number,
    phi0: number,
    colIdx: 0 | 1 | 2 | 3,
    kindTag: OrbitKind,
  ): OrbitParams {
    const omega = 0.66 / Math.pow(r / 36 + 0.78, 0.68);
    const armEnv = smoothstep(10, 34, r) * (1 - 0.24 * smoothstep(148, 192, r));

    let jam1 = 0;
    let jam2 = 0;
    let radBreath = 0;
    let inArms = false;
    let angleJitter = 0;

    if (kindTag === 'bulge') {
      jam1 = 0.16 * armEnv;
      jam2 = 0.07 * armEnv;
      radBreath = 0.02;
      inArms = false;
      angleJitter = randNorm() * 0.1;
    } else if (kindTag === 'arm-core') {
      jam1 = (0.37 + rand() * 0.05) * armEnv;
      jam2 = (0.29 + rand() * 0.06) * armEnv;
      radBreath = 0.055 * armEnv;
      inArms = true;
      angleJitter = randNorm() * (0.052 + 0.07 * (r / 205));
    } else if (kindTag === 'arm-soft') {
      jam1 = (0.29 + rand() * 0.08) * armEnv;
      jam2 = (0.15 + rand() * 0.08) * armEnv;
      radBreath = 0.045 * armEnv;
      inArms = true;
      angleJitter = randNorm() * (0.115 + 0.095 * (r / 205));
    } else {
      jam1 = 0.14 * armEnv;
      jam2 = 0;
      radBreath = 0.02;
      inArms = false;
      angleJitter = randNorm() * 0.22;
    }

    const zSpread =
      kindTag === 'bulge' ? 9.0 : kindTag === 'halo' ? 14.0 : 2.5 + (r / 210) * 2.4;
    const zOff = randNorm() * zSpread;

    return {
      r,
      phi0,
      omega,
      jam1,
      jam2,
      radBreath,
      inArms,
      angleJitter,
      zOff,
      colIdx,
      twSpeed: 0.85 + rand() * 1.9,
      twPhase: rand() * Math.PI * 2,
      armBaseR: WIND * Math.log(1 + r / 20),
      sqEnv: smoothstep(20, 68, r),
    };
  }

  const parsed = CAMPUS_GEOMETRY.map((rec: CampusPrimitive) => {
    const [kind, a, b, c, d, sw, colIdx, opacity, dashed, beacon, dIn] = rec;
    let tx = 0;
    let ty = 0;
    let len = 0;
    let angle = 0;
    let x1 = 0;
    let y1 = 0;
    let x2 = 0;
    let y2 = 0;
    let rx = 0;
    let ry = 0;
    let rw = 0;
    let rh = 0;

    if (kind === 0) {
      x1 = a + OFFSET_X;
      y1 = b + OFFSET_Y;
      x2 = c + OFFSET_X;
      y2 = d + OFFSET_Y;
      tx = (x1 + x2) / 2;
      ty = (y1 + y2) / 2;
      len = Math.hypot(x2 - x1, y2 - y1);
      angle = Math.atan2(y2 - y1, x2 - x1);
    } else {
      rx = a + OFFSET_X;
      ry = b + OFFSET_Y;
      rw = c;
      rh = d;
      tx = rx + rw / 2;
      ty = ry + rh / 2;
      len = Math.hypot(rw, rh);
    }

    return {
      kind,
      x1,
      y1,
      x2,
      y2,
      rx,
      ry,
      rw,
      rh,
      tx,
      ty,
      len,
      angle,
      sw,
      colIdx,
      opacity,
      dashed,
      beacon,
      dIn,
      targetAng: Math.atan2(ty - CY, tx - CX),
    };
  });

  const order = parsed.map((_, i) => i).sort((a, b) => parsed[a].targetAng - parsed[b].targetAng);
  const uniformPhi = new Array<number>(parsed.length);
  for (let rank = 0; rank < order.length; rank++) {
    uniformPhi[order[rank]] = ((rank + 0.5) / order.length) * Math.PI * 2;
  }

  const SIZE_SCALE = 1.18;

  const archItems: ArchItem[] = parsed.map((p, idx) => {
    let r: number;
    let tag: OrbitKind;
    let size: number;
    let baseAlpha: number;
    let bStyle: BlockStyle = 0;

    if (p.beacon) {
      r = 5 + rand() * 14;
      tag = 'bulge';
      size = 3.6 * SIZE_SCALE;
      baseAlpha = 0.94;
      bStyle = 1;
    } else if (p.kind === 1) {
      r = 26 + rand() * 88;
      tag = 'arm-core';
      size = 4.7 * SIZE_SCALE;
      baseAlpha = 0.8;
      bStyle = 2;
    } else if (p.dIn >= 380) {
      r = 98 + rand() * 76;
      tag = rand() < 0.7 ? 'arm-core' : 'arm-soft';
      size = (p.colIdx === 0 ? 2.4 : 3.4) * SIZE_SCALE;
      baseAlpha = p.colIdx === 0 ? 0.8 : 0.92;
      bStyle = p.colIdx !== 0 ? 1 : rand() < 0.38 ? 3 : 0;
    } else if (p.dIn >= 180) {
      r = 22 + rand() * 78;
      tag = rand() < 0.72 ? 'arm-core' : 'arm-soft';
      size = (rand() < 0.52 ? 2.4 : 3.4) * SIZE_SCALE;
      baseAlpha = 0.84;
      bStyle = rand() < 0.44 ? 3 : 0;
    } else {
      r = 32 + rand() * 128;
      tag = rand() < 0.72 ? 'arm-core' : 'arm-soft';
      size = (p.colIdx === 0 ? 2.4 : 3.4) * SIZE_SCALE;
      baseAlpha = p.colIdx === 0 ? 0.8 : 0.92;
      bStyle = p.colIdx !== 0 ? 1 : rand() < 0.38 ? 3 : 0;
    }

    const orb = makeOrbitParams(r, uniformPhi[idx], p.colIdx, tag);
    const normDelay = clamp(p.dIn / 560, 0, 1);

    return {
      ...orb,
      archColIdx: p.colIdx,
      kind: p.kind,
      x1: p.x1,
      y1: p.y1,
      x2: p.x2,
      y2: p.y2,
      rx: p.rx,
      ry: p.ry,
      rw: p.rw,
      rh: p.rh,
      tx: p.tx,
      ty: p.ty,
      len: p.len,
      angle: p.angle,
      sw: p.sw,
      opacity: p.opacity,
      dashed: p.dashed,
      beacon: p.beacon,
      size,
      bStyle,
      baseAlpha,
      startT: normDelay * 0.42,
      spanT: 0.56,
      rot0: (rand() - 0.5) * 1.4,
      swirlAmp: 22 + rand() * 22,
    };
  });

  // Curated high-impact voxel distribution (~400 dust + 264 arch = 664 particles; crisp spiral arms with 44% less work)
  const dustBlocks: DustBlock[] = [];
  const GOLDEN = 2.399963229728653;

  for (let i = 0; i < 88; i++) {
    const r = Math.pow(rand(), 1.7) * 40 + 1.4;
    const phi0 = (i * GOLDEN + rand() * 0.25) % (Math.PI * 2);
    const u = rand();
    const colIdx: 0 | 1 | 2 | 3 =
      r < 15
        ? u < 0.18
          ? 2
          : u < 0.78
            ? 3
            : 0
        : u < 0.08
          ? 2
          : u < 0.42
            ? 3
            : u < 0.74
              ? 0
              : 1;
    const orb = makeOrbitParams(r, phi0, colIdx, 'bulge');
    const lum = rand();
    const size = (lum < 0.54 ? 1.9 : lum < 0.86 ? 2.7 : 3.5) * SIZE_SCALE;
    dustBlocks.push({
      ...orb,
      size,
      bStyle: size >= 3.5 ? 3 : 0,
      baseAlpha: (0.34 + rand() * 0.5) * (1 - 0.26 * (r / 46)),
      fadeStart: rand() * 0.14,
      fadeSpan: 0.4 + rand() * 0.18,
    });
  }

  for (let i = 0; i < 210; i++) {
    const r = 16 + Math.pow(rand(), 0.88) * 162;
    const phi0 = (i * GOLDEN + rand() * 0.22) % (Math.PI * 2);
    const u = rand();
    const colIdx: 0 | 1 | 2 | 3 = u < 0.56 ? 0 : u < 0.92 ? 1 : u < 0.97 ? 2 : 3;
    const orb = makeOrbitParams(r, phi0, colIdx, 'arm-core');
    const lum = rand();
    const size =
      (lum < 0.44 ? 1.8 : lum < 0.78 ? 2.7 : lum < 0.94 ? 3.5 : 4.4) * SIZE_SCALE;
    let bStyle: BlockStyle = 0;
    if (size >= 4.4) bStyle = rand() < 0.46 ? 2 : 1;
    else if (size >= 3.4) bStyle = rand() < 0.48 ? 3 : 1;
    else if (size >= 2.7) bStyle = rand() < 0.38 ? 3 : 0;
    const radialFade = 1 - 0.4 * smoothstep(122, 184, r);
    dustBlocks.push({
      ...orb,
      size,
      bStyle,
      baseAlpha: (0.32 + rand() * 0.58) * radialFade,
      fadeStart: rand() * 0.16,
      fadeSpan: 0.38 + rand() * 0.2,
    });
  }

  for (let i = 0; i < 72; i++) {
    const r = 22 + Math.pow(rand(), 0.94) * 160;
    const phi0 = (i * GOLDEN + 1.1 + rand() * 0.28) % (Math.PI * 2);
    const u = rand();
    const colIdx: 0 | 1 | 2 | 3 = u < 0.68 ? 0 : u < 0.95 ? 1 : 3;
    const orb = makeOrbitParams(r, phi0, colIdx, 'arm-soft');
    const size = (rand() < 0.6 ? 1.7 : 2.4) * SIZE_SCALE;
    const radialFade = 1 - 0.48 * smoothstep(120, 184, r);
    dustBlocks.push({
      ...orb,
      size,
      bStyle: 0,
      baseAlpha: (0.2 + rand() * 0.34) * radialFade,
      fadeStart: rand() * 0.14,
      fadeSpan: 0.36 + rand() * 0.18,
    });
  }

  for (let i = 0; i < 30; i++) {
    const r = 60 + rand() * 126;
    const phi0 = (i * GOLDEN + 2.2) % (Math.PI * 2);
    const colIdx: 0 | 1 | 2 | 3 = rand() < 0.76 ? 0 : 1;
    const orb = makeOrbitParams(r, phi0, colIdx, 'halo');
    dustBlocks.push({
      ...orb,
      size: (rand() < 0.65 ? 1.6 : 2.3) * SIZE_SCALE,
      bStyle: 0,
      baseAlpha: 0.18 + rand() * 0.24,
      fadeStart: rand() * 0.12,
      fadeSpan: 0.34 + rand() * 0.18,
    });
  }

  cachedModel = { archItems, dustBlocks };
  return cachedModel;
}

/**
 * Generates an instant 0ms first-paint SVG snapshot at INITIAL_SIM_TIME,
 * batched into compact <path> elements with integer coordinates (~11KB).
 */
export function renderInitialGalaxySvg(className = 'poster-artwork poster-artwork-ssr'): string {
  const { archItems, dustBlocks } = getGalaxyModel();
  const TIER_ALPHAS = [0.28, 0.58, 0.9] as const;
  const buckets: string[][] = Array.from({ length: 12 }, () => []);
  const wireBuckets: string[][] = Array.from({ length: 4 }, () => []);

  const omPt = OMEGA_P * INITIAL_SIM_TIME;
  const sqShift = omPt * 0.35;

  const pushBlock = (
    x: number,
    y: number,
    size: number,
    colIdx: 0 | 1 | 2 | 3,
    alpha: number,
    bStyle: BlockStyle,
  ) => {
    if (alpha <= 0.08 || x < -8 || x > LOGICAL_W + 8 || y < -8 || y > LOGICAL_H + 8) return;
    const s = Math.max(1, Math.round(size));
    const x0 = Math.round(x - s * 0.5);
    const y0 = Math.round(y - s * 0.5);

    if (bStyle === 2) {
      wireBuckets[colIdx].push(`M${x0} ${y0}h${s}v${s}h-${s}z`);
      return;
    }

    const tier = alpha < 0.42 ? 0 : alpha < 0.74 ? 1 : 2;
    buckets[colIdx * 3 + tier].push(`M${x0} ${y0}h${s}v${s}h-${s}z`);

    if (bStyle === 1 && alpha >= 0.52) {
      const aura = s + 3;
      const ax0 = Math.round(x - aura * 0.5);
      const ay0 = Math.round(y - aura * 0.5);
      buckets[colIdx * 3 + 0].push(`M${ax0} ${ay0}h${aura}v${aura}h-${aura}z`);
    }
  };

  for (let i = 0; i < dustBlocks.length; i++) {
    const s = dustBlocks[i];
    evalOrbitInto(s, INITIAL_SIM_TIME, omPt, sqShift);
    pushBlock(orbOut.x, orbOut.y, s.size * orbOut.persp, s.colIdx, orbOut.alpha, s.bStyle);
  }

  for (let i = 0; i < archItems.length; i++) {
    const it = archItems[i];
    evalOrbitInto(it, INITIAL_SIM_TIME, omPt, sqShift);
    pushBlock(orbOut.x, orbOut.y, it.size * orbOut.persp, it.colIdx, orbOut.alpha, it.bStyle);
  }

  const paths: string[] = [];
  for (let colIdx = 0; colIdx < 4; colIdx++) {
    const col = COLORS[colIdx];
    for (let tier = 0; tier < 3; tier++) {
      const segs = buckets[colIdx * 3 + tier];
      if (segs.length > 0) {
        paths.push(`<path fill="${col}" fill-opacity="${TIER_ALPHAS[tier]}" d="${segs.join('')}"/>`);
      }
    }
    if (wireBuckets[colIdx].length > 0) {
      paths.push(
        `<path fill="none" stroke="${col}" stroke-opacity="0.72" stroke-width="1" d="${wireBuckets[colIdx].join('')}"/>`,
      );
    }
  }

  return `<svg class="${className}" viewBox="0 0 ${LOGICAL_W} ${LOGICAL_H}" width="${LOGICAL_W}" height="${LOGICAL_H}" aria-hidden="true" focusable="false">${paths.join('')}</svg>`;
}

// Flat typed-array batch buffer for ultra-fast Canvas 2D rendering (zero per-frame GC, ~24 draw calls instead of ~2,500)
const ALPHA_TIERS = [0.16, 0.36, 0.62, 0.92] as const;
const TIER_COUNT = 4;
const COLOR_COUNT = 4;
const MAIN_BUCKETS = COLOR_COUNT * TIER_COUNT; // 16 buckets: colIdx * 4 + tier
const BATCH_CAP = 512;

interface RectBatch {
  data: Float32Array; // [x, y, w, h] * count
  len: number;
}

function makeBatch(cap = BATCH_CAP): RectBatch {
  return { data: new Float32Array(cap * 4), len: 0 };
}

function pushRect(b: RectBatch, x: number, y: number, w: number, h: number): void {
  const idx = b.len;
  if (idx + 4 > b.data.length) return;
  b.data[idx] = x;
  b.data[idx + 1] = y;
  b.data[idx + 2] = w;
  b.data[idx + 3] = h;
  b.len = idx + 4;
}

function alphaTier(a: number): number {
  return a < 0.26 ? 0 : a < 0.48 ? 1 : a < 0.76 ? 2 : 3;
}

export function initLpGalaxy(
  canvas: HTMLCanvasElement,
  initialAssembled: boolean,
): LpGalaxyController {
  const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true }) || canvas.getContext('2d');
  if (!ctx) {
    return { setAssembled: () => {}, destroy: () => {} };
  }

  const { archItems, dustBlocks } = getGalaxyModel();
  const archCount = archItems.length;

  // Flat TypedArrays for evaluated arch positions (zero object allocation per frame)
  const evalX = new Float32Array(archCount);
  const evalY = new Float32Array(archCount);
  const evalU = new Float32Array(archCount);

  // Pre-allocated rect batches: eliminates ~2,500 fillStyle/globalAlpha changes per frame
  const fillBatches: RectBatch[] = Array.from({ length: MAIN_BUCKETS }, () => makeBatch(BATCH_CAP));
  const shadeBatches: RectBatch[] = Array.from({ length: COLOR_COUNT }, () => makeBatch(256));
  const wireBatches: RectBatch[] = Array.from({ length: COLOR_COUNT }, () => makeBatch(128));
  const hiBatch = makeBatch(256);

  let curDpr = 0;
  function syncBackingStore(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (dpr === curDpr) return;
    curDpr = dpr;
    canvas.width = Math.round(LOGICAL_W * dpr);
    canvas.height = Math.round(LOGICAL_H * dpr);
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function queueVoxelBlock(
    x: number,
    y: number,
    size: number,
    colIdx: 0 | 1 | 2 | 3,
    alpha: number,
    bStyle: BlockStyle,
  ): void {
    if (alpha <= 0.025 || x < -10 || x > LOGICAL_W + 10 || y < -10 || y > LOGICAL_H + 10) return;

    const px = Math.round(x * 2) * 0.5;
    const py = Math.round(y * 2) * 0.5;
    const half = size * 0.5;
    const x0 = px - half;
    const y0 = py - half;

    if (bStyle === 2) {
      pushRect(wireBatches[colIdx], x0, y0, size, size);
      const core = Math.max(1.2, size * 0.28);
      pushRect(fillBatches[colIdx * TIER_COUNT + alphaTier(alpha * 0.54)], px - core * 0.5, py - core * 0.5, core, core);
      return;
    }

    if (bStyle === 1) {
      const aura = size + 3.6;
      pushRect(fillBatches[colIdx * TIER_COUNT + 0], px - aura * 0.5, py - aura * 0.5, aura, aura);

      if (size >= 3.2) {
        const tick = Math.max(1.2, size * 0.34);
        const gap = half + 1.0;
        const tickBatch = fillBatches[colIdx * TIER_COUNT + alphaTier(alpha * 0.44)];
        pushRect(tickBatch, px - tick * 0.5, py - gap - tick, tick, tick);
        pushRect(tickBatch, px - tick * 0.5, py + gap, tick, tick);
        pushRect(tickBatch, px - gap - tick, py - tick * 0.5, tick, tick);
        pushRect(tickBatch, px + gap, py - tick * 0.5, tick, tick);
      }

      pushRect(shadeBatches[colIdx], x0, y0, size, size);
      pushRect(fillBatches[colIdx * TIER_COUNT + alphaTier(alpha)], x0, y0, size, size * 0.72);
      const hi = Math.max(1.1, size * 0.36);
      pushRect(hiBatch, x0, y0, hi, hi);
      return;
    }

    if (bStyle === 3) {
      pushRect(shadeBatches[colIdx], x0, y0, size, size);
      pushRect(fillBatches[colIdx * TIER_COUNT + alphaTier(alpha * 0.96)], x0, y0, size, size * 0.62);
      pushRect(hiBatch, x0, y0, size * 0.48, Math.max(0.9, size * 0.3));
      return;
    }

    pushRect(fillBatches[colIdx * TIER_COUNT + alphaTier(alpha)], x0, y0, size, size);
  }

  function flushVoxelBatches(g: CanvasRenderingContext2D): void {
    // 1. Shade bases (at most 4 state changes)
    g.globalAlpha = 0.84;
    for (let c = 0; c < COLOR_COUNT; c++) {
      const b = shadeBatches[c];
      if (b.len === 0) continue;
      g.fillStyle = SHADE_COLORS[c];
      const d = b.data;
      g.beginPath();
      for (let i = 0; i < b.len; i += 4) {
        g.rect(d[i], d[i + 1], d[i + 2], d[i + 3]);
      }
      g.fill();
      b.len = 0;
    }

    // 2. Primary colored fills grouped by color x opacity tier (at most 16 calls)
    for (let c = 0; c < COLOR_COUNT; c++) {
      g.fillStyle = COLORS[c];
      for (let tier = 0; tier < TIER_COUNT; tier++) {
        const b = fillBatches[c * TIER_COUNT + tier];
        if (b.len === 0) continue;
        g.globalAlpha = ALPHA_TIERS[tier];
        const d = b.data;
        g.beginPath();
        for (let i = 0; i < b.len; i += 4) {
          g.rect(d[i], d[i + 1], d[i + 2], d[i + 3]);
        }
        g.fill();
        b.len = 0;
      }
    }

    // 3. Wireframe hollow voxels (at most 4 calls)
    g.globalAlpha = 0.78;
    g.lineWidth = 1.0;
    for (let c = 0; c < COLOR_COUNT; c++) {
      const b = wireBatches[c];
      if (b.len === 0) continue;
      g.strokeStyle = COLORS[c];
      const d = b.data;
      g.beginPath();
      for (let i = 0; i < b.len; i += 4) {
        g.rect(d[i], d[i + 1], d[i + 2], d[i + 3]);
      }
      g.stroke();
      b.len = 0;
    }

    // 4. Specular highlights (1 call)
    if (hiBatch.len > 0) {
      g.fillStyle = '#ffffff';
      g.globalAlpha = 0.5;
      const d = hiBatch.data;
      g.beginPath();
      for (let i = 0; i < hiBatch.len; i += 4) {
        g.rect(d[i], d[i + 1], d[i + 2], d[i + 3]);
      }
      g.fill();
      hiBatch.len = 0;
    }
  }

  function renderFrame(t: number, masterT: number): void {
    syncBackingStore();
    const g = ctx!;
    g.clearRect(0, 0, LOGICAL_W, LOGICAL_H);

    const omPt = OMEGA_P * t;
    const sqShift = omPt * 0.35;

    if (masterT < 0.78) {
      for (let i = 0; i < dustBlocks.length; i++) {
        const s = dustBlocks[i];
        const fadeU = clamp((masterT - s.fadeStart) / s.fadeSpan, 0, 1);
        const vis = 1 - easeOutCubic(fadeU);
        if (vis <= 0.015) continue;

        evalOrbitInto(s, t, omPt, sqShift);
        const pull = easeInOutCubic(fadeU) * 0.22;
        const x = orbOut.x + (CX - orbOut.x) * pull;
        const y = orbOut.y + (CY - orbOut.y) * pull;
        const sz = s.size * orbOut.persp * (0.76 + 0.24 * vis);
        queueVoxelBlock(x, y, sz, s.colIdx, orbOut.alpha * vis, s.bStyle);
      }
    }

    for (let i = 0; i < archCount; i++) {
      const it = archItems[i];
      const raw = clamp((masterT - it.startT) / it.spanT, 0, 1);
      const u = easeInOutCubic(raw);
      let x = it.tx;
      let y = it.ty;

      if (u < 0.999) {
        evalOrbitInto(it, t, omPt, sqShift);
        const inv = 1 - u;
        const ctrlX = (orbOut.x + it.tx) * 0.5 + orbOut.tx * it.swirlAmp * inv;
        const ctrlY = (orbOut.y + it.ty) * 0.5 + orbOut.ty * it.swirlAmp * inv;
        x = inv * inv * orbOut.x + 2 * inv * u * ctrlX + u * u * it.tx;
        y = inv * inv * orbOut.y + 2 * inv * u * ctrlY + u * u * it.ty;
        const blockFade = 1 - smoothstep(0.28, 0.74, u);
        const blockAlpha = orbOut.alpha * blockFade;
        if (blockAlpha > 0.02) {
          queueVoxelBlock(x, y, it.size * orbOut.persp, it.colIdx, blockAlpha, it.bStyle);
        }
      }
      evalX[i] = x;
      evalY[i] = y;
      evalU[i] = u;
    }

    flushVoxelBatches(g);

    // Architectural wireframe convergence (zero shadowBlur: uses cheap additive amber halo instead)
    if (masterT > 0.04) {
      g.lineCap = 'square';
      g.lineJoin = 'miter';
      let curDashed = -1;
      for (let i = 0; i < archCount; i++) {
        const it = archItems[i];
        const u = evalU[i];
        const formT = smoothstep(0.22, 0.96, u);
        if (formT <= 0.005) continue;

        const x = evalX[i];
        const y = evalY[i];
        const col = COLORS[it.archColIdx];
        const alpha = it.opacity * formT;

        if (it.kind === 0) {
          const curHalfLen = it.len * 0.5 * (0.1 + 0.9 * easeOutCubic(formT));
          const curAngle = it.angle + it.rot0 * (1 - formT) * (1 - formT);
          const dx = Math.cos(curAngle) * curHalfLen;
          const dy = Math.sin(curAngle) * curHalfLen;

          if (it.dashed !== curDashed) {
            g.setLineDash(it.dashed ? [2, 4] : []);
            curDashed = it.dashed;
          }
          g.strokeStyle = col;
          g.lineWidth = it.sw;
          g.globalAlpha = alpha;
          g.beginPath();
          g.moveTo(x - dx, y - dy);
          g.lineTo(x + dx, y + dy);
          g.stroke();

          if (it.beacon && formT > 0.55) {
            const glowT = smoothstep(0.55, 1.0, formT);
            g.globalAlpha = 0.24 * glowT;
            g.lineWidth = it.sw + 4;
            g.beginPath();
            g.moveTo(x - dx, y - dy);
            g.lineTo(x + dx, y + dy);
            g.stroke();
          }
        } else if (it.kind === 1) {
          const sc = 0.25 + 0.75 * easeOutCubic(formT);
          const w = it.rw * sc;
          const h = it.rh * sc;
          if (curDashed !== 0) {
            g.setLineDash([]);
            curDashed = 0;
          }
          g.strokeStyle = col;
          g.lineWidth = it.sw;
          g.globalAlpha = alpha;
          g.strokeRect(x - w / 2, y - h / 2, w, h);
        } else {
          const sc = 0.45 + 0.55 * easeOutCubic(formT);
          const w = it.rw * sc;
          const h = it.rh * sc;
          if (it.beacon && formT > 0.55) {
            const glowT = smoothstep(0.55, 1.0, formT);
            g.fillStyle = col;
            g.globalAlpha = 0.22 * glowT;
            g.fillRect(x - w / 2 - 2.5, y - h / 2 - 2.5, w + 5, h + 5);
          }
          g.fillStyle = col;
          g.globalAlpha = alpha;
          g.fillRect(x - w / 2, y - h / 2, w, h);
        }
      }
      if (curDashed === 1) g.setLineDash([]);
    }
    g.globalAlpha = 1;
  }

  const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = reducedMq.matches;
  let targetMorph = reducedMotion || initialAssembled ? 1 : 0;
  let masterT = targetMorph;
  let simTime = INITIAL_SIM_TIME;
  let rafId = 0;
  let lastTs = 0;
  let lastDrawTs = 0;
  let destroyed = false;
  let isInViewport = true;

  function stopLoop(): void {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
    lastDrawTs = 0;
  }

  function needsLoop(): boolean {
    if (destroyed || document.hidden || reducedMotion || !isInViewport) return false;
    return targetMorph === 0 || Math.abs(masterT - targetMorph) > 0.0005;
  }

  function tick(ts: number): void {
    rafId = 0;
    if (!needsLoop()) return;

    const isMorphing = Math.abs(masterT - targetMorph) > 0.0005;
    if (!isMorphing && lastDrawTs && ts - lastDrawTs < IDLE_FRAME_INTERVAL_MS - 1) {
      rafId = requestAnimationFrame(tick);
      return;
    }

    const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 1 / 60;
    lastTs = ts;
    lastDrawTs = ts;

    if (masterT < 0.999) {
      simTime += dt;
    }

    if (targetMorph > masterT) {
      masterT = Math.min(1, masterT + dt / CONVERGE_DURATION);
    } else if (targetMorph < masterT) {
      masterT = Math.max(0, masterT - dt / DISPERSE_DURATION);
    }

    renderFrame(simTime, masterT);

    if (needsLoop()) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function ensureRunning(): void {
    if (destroyed) return;
    if (reducedMotion) {
      stopLoop();
      masterT = targetMorph;
      renderFrame(simTime, masterT);
      return;
    }
    if (!needsLoop()) {
      stopLoop();
      if (isInViewport) renderFrame(simTime, masterT);
      return;
    }
    if (!rafId) {
      lastTs = 0;
      lastDrawTs = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  const onVisibility = (): void => {
    if (document.hidden) {
      stopLoop();
    } else {
      ensureRunning();
    }
  };

  let resizeRaf = 0;
  const onResize = (): void => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      curDpr = 0;
      renderFrame(simTime, masterT);
    });
  };

  const onReducedChange = (e: MediaQueryListEvent): void => {
    reducedMotion = e.matches;
    if (reducedMotion) {
      targetMorph = 1;
    }
    ensureRunning();
  };

  const onBeforePrint = (): void => {
    stopLoop();
    renderFrame(simTime, 1);
  };

  const onAfterPrint = (): void => {
    ensureRunning();
  };

  let io: IntersectionObserver | null = null;
  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver(
      (entries) => {
        const nextVis = entries.some((e) => e.isIntersecting);
        if (nextVis !== isInViewport) {
          isInViewport = nextVis;
          if (isInViewport) ensureRunning();
          else stopLoop();
        }
      },
      { rootMargin: '80px' },
    );
    io.observe(canvas);
  }

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('resize', onResize, { passive: true });
  window.addEventListener('beforeprint', onBeforePrint);
  window.addEventListener('afterprint', onAfterPrint);
  reducedMq.addEventListener?.('change', onReducedChange);

  renderFrame(simTime, masterT);
  canvas.dataset.ready = 'true';
  canvas.parentElement?.setAttribute('data-canvas-ready', 'true');
  // Release SSR SVG from DOM once canvas has drawn frame 0
  canvas.parentElement?.querySelector('.poster-artwork-ssr')?.remove();
  ensureRunning();

  return {
    setAssembled(assembled: boolean): void {
      targetMorph = assembled ? 1 : 0;
      ensureRunning();
    },
    destroy(): void {
      destroyed = true;
      stopLoop();
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      io?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      reducedMq.removeEventListener?.('change', onReducedChange);
    },
  };
}
