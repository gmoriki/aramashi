/**
 * Borderless voxel-to-primitive architectural blueprint flow canvas for Mobile PC・AI tab.
 * Renders directly on the Evergreen / Paper background without enclosing box frames.
 * - Shared backbone (Official Sources -> Aramashi clocktower & timeline) stays anchored
 * - Only the diff primitives (PC console vs. AI bot, single vs. bidirectional rails,
 *   return provenance direction, and diff labels) morph dynamically via curved Bézier voxel swirl
 */

export type MobileFlowMode = 'pc' | 'ai';
export type MobileFlowSkin = 'evergreen' | 'paper';

export interface MobileFlowController {
  setMode: (mode: MobileFlowMode) => void;
  getMode: () => MobileFlowMode;
  setSkin: (skin: MobileFlowSkin) => void;
  destroy: () => void;
}

interface RawPrim {
  kind: 0 | 1 | 2; // 0=line, 1=strokeRect, 2=fillRect
  a: number;
  b: number;
  c: number;
  d: number;
  sw?: number;
  col?: number;
  op?: number;
  dashed?: number;
  beacon?: number;
  delay?: number;
}

interface CompiledPrim {
  kind: 0 | 1 | 2;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  rx?: number;
  ry?: number;
  rw?: number;
  rh?: number;
  tx: number;
  ty: number;
  len: number;
  angle: number;
  sw: number;
  col: number;
  op: number;
  dashed: number;
  beacon: number;
  delay: number;
}

interface Slot {
  rx: number;
  ry: number;
  colIdx: number;
  bStyle: 0 | 1 | 2 | 3;
  size: number;
  rot0: number;
  swirlSign: number;
  swirlAmp: number;
  stagger: number;
  twPhase: number;
}

interface Palette {
  colors: readonly [string, string, string, string];
  shades: readonly [string, string, string, string];
  glow: string;
  ambientAlpha: number;
}

const LOGICAL_W = 360;
const LOGICAL_H = 172;
const MORPH_DURATION = 0.86;
const POOL_SIZE = 104;

const PALETTES: Record<MobileFlowSkin, Palette> = {
  evergreen: {
    colors: ['#e7eeea', '#5cc498', '#fbbf24', '#9db0a4'],
    shades: ['#8ea398', '#267856', '#b36604', '#6d7f74'],
    glow: 'rgba(251, 191, 36, 0.56)',
    ambientAlpha: 0.08,
  },
  paper: {
    colors: ['#10241b', '#165940', '#b45309', '#52645a'],
    shades: ['#42564b', '#0d3d2b', '#7c3605', '#7e8f85'],
    glow: 'rgba(180, 83, 9, 0.24)',
    ambientAlpha: 0.06,
  },
};

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeOutCubic = (t: number): number => {
  const inv = 1 - clamp(t, 0, 1);
  return 1 - inv * inv * inv;
};
const easeInOutCubic = (t: number): number => {
  const k = clamp(t, 0, 1);
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) * 0.5;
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

const line = (x1: number, y1: number, x2: number, y2: number, opts: Partial<RawPrim> = {}): RawPrim => ({
  kind: 0,
  a: x1,
  b: y1,
  c: x2,
  d: y2,
  ...opts,
});
const rect = (x: number, y: number, w: number, h: number, opts: Partial<RawPrim> = {}): RawPrim => ({
  kind: 1,
  a: x,
  b: y,
  c: w,
  d: h,
  ...opts,
});
const box = (x: number, y: number, w: number, h: number, opts: Partial<RawPrim> = {}): RawPrim => ({
  kind: 2,
  a: x,
  b: y,
  c: w,
  d: h,
  ...opts,
});

/* =========================================================================
   SHARED BACKBONE (360 x 172, zero outer boxes):
   Left (cx 46): Classical ministry facade
   Center (cx 180): University clocktower + 5-tick timeline axis
   ========================================================================= */
function buildBackbone(): RawPrim[] {
  const p: RawPrim[] = [];

  // Left: Classical ministry facade (no enclosing card box)
  p.push(line(24, 52, 68, 52, { sw: 1.35, col: 0, op: 0.92, delay: 0.02 }));
  p.push(line(30, 46, 62, 46, { sw: 1.2, col: 0, op: 0.78, delay: 0.03 }));
  p.push(line(36, 41, 56, 41, { sw: 1.15, col: 0, op: 0.65, delay: 0.04 }));
  [30, 40.5, 51.5, 62].forEach((x, idx) => {
    p.push(line(x, 52, x, 78, { sw: 1.3, col: 0, op: 0.88, delay: 0.05 + idx * 0.01 }));
  });
  p.push(line(20, 78, 72, 78, { sw: 1.35, col: 0, op: 0.92, delay: 0.08 }));

  // Wire: Left -> Center
  p.push(line(80, 65, 118, 65, { sw: 1.35, col: 1, op: 0.86, delay: 0.1 }));

  // Center: University Clocktower wireframe (LP motif, borderless)
  p.push(line(180, 31, 180, 39, { sw: 1.25, col: 0, op: 0.92, delay: 0.05 }));
  p.push(box(177.8, 28, 4.4, 3, { col: 2, op: 0.98, beacon: 1, delay: 0.06 }));
  p.push(rect(170, 39, 20, 29, { sw: 1.25, col: 0, op: 0.92, delay: 0.07 }));
  p.push(rect(175.5, 44.5, 9, 9, { sw: 1.25, col: 2, op: 0.98, beacon: 1, delay: 0.08 }));
  p.push(rect(154, 51, 16, 17, { sw: 1.1, col: 0, op: 0.72, delay: 0.09 }));
  p.push(rect(190, 51, 16, 17, { sw: 1.1, col: 0, op: 0.72, delay: 0.09 }));
  p.push(line(142, 68, 218, 68, { sw: 1.0, col: 0, op: 0.38, delay: 0.1 }));

  // Timeline axis inside hub
  p.push(line(136, 84, 224, 84, { sw: 1.2, col: 0, op: 0.42, delay: 0.11 }));
  [146, 163, 180, 197, 214].forEach((tx, idx) => {
    const isLatest = idx === 4;
    p.push(
      line(tx, isLatest ? 78 : 80, tx, isLatest ? 90 : 88, {
        sw: isLatest ? 2.1 : 1.35,
        col: isLatest ? 2 : idx >= 2 ? 1 : 0,
        op: 0.94,
        beacon: isLatest ? 1 : 0,
        delay: 0.12 + idx * 0.02,
      }),
    );
  });

  return p;
}

/* =========================================================================
   DIFF PRIMITIVES — PC MODE (Initial view)
   ========================================================================= */
function buildPcPrimitives(): RawPrim[] {
  const p = [...buildBackbone()];

  // Center bottom diff: 3-lane timeline swimlanes
  [99, 106, 113].forEach((ly, i) => {
    p.push(line(146, ly, 214, ly, { sw: 0.95, col: 0, op: 0.32, delay: 0.08 + i * 0.03 }));
    p.push(line(154 + i * 7, ly, 206 - i * 5, ly, { sw: 2.1, col: 1, op: 0.84, delay: 0.12 + i * 0.03 }));
    p.push(
      box(206 - i * 5, ly - 2.1, 4.2, 4.2, {
        col: i === 0 ? 2 : 0,
        op: 0.96,
        beacon: i === 0 ? 1 : 0,
        delay: 0.16 + i * 0.03,
      }),
    );
  });

  // Wire diff: Center -> PC Display (single forward rail)
  p.push(line(238, 65, 268, 65, { sw: 1.4, col: 1, op: 0.9, delay: 0.16 }));

  // Right diff: Wide PC Monitor Console Wireframe (cx 312)
  p.push(rect(278, 42, 68, 44, { sw: 1.35, col: 0, op: 0.94, delay: 0.18 }));
  p.push(line(278, 51, 346, 51, { sw: 1.0, col: 0, op: 0.42, delay: 0.21 }));
  p.push(line(294, 51, 294, 86, { sw: 1.0, col: 0, op: 0.42, delay: 0.22 }));
  // Today vertical guide
  p.push(line(335, 53, 335, 84, { sw: 1.35, col: 1, op: 0.88, delay: 0.25 }));
  // 3 swimlanes inside monitor + amber beacon
  [60, 69, 78].forEach((ly, i) => {
    p.push(line(299, ly, 340, ly, { sw: 1.0, col: 0, op: 0.38, delay: 0.26 + i * 0.03 }));
    p.push(line(303 + i * 3, ly, 329 - i * 5, ly, { sw: 1.6, col: 1, op: 0.82, delay: 0.28 + i * 0.03 }));
    p.push(
      box(329 - i * 5, ly - 2, 4, 4, {
        col: i < 2 ? 2 : 1,
        op: 0.96,
        beacon: i === 0 ? 1 : 0,
        delay: 0.3 + i * 0.03,
      }),
    );
  });
  // Monitor stand
  p.push(line(312, 86, 312, 95, { sw: 1.45, col: 0, op: 0.88, delay: 0.32 }));
  p.push(line(298, 95, 326, 95, { sw: 1.45, col: 0, op: 0.88, delay: 0.34 }));

  // Return provenance rail (PC -> Official Sources, amber dashed)
  p.push(line(312, 116, 312, 144, { sw: 1.25, col: 2, op: 0.8, dashed: 1, delay: 0.36 }));
  p.push(line(46, 144, 312, 144, { sw: 1.25, col: 2, op: 0.8, dashed: 1, delay: 0.38 }));
  p.push(line(46, 144, 46, 118, { sw: 1.25, col: 2, op: 0.8, dashed: 1, delay: 0.4 }));

  return p;
}

/* =========================================================================
   DIFF PRIMITIVES — AI / MCP MODE
   ========================================================================= */
function buildAiPrimitives(): RawPrim[] {
  const p = [...buildBackbone()];

  // Center bottom diff: /mcp & /llms.txt compact terminal markers
  p.push(box(144, 101.5, 4.6, 4.6, { col: 2, op: 0.98, beacon: 1, delay: 0.1 }));
  p.push(line(152, 103.8, 174, 103.8, { sw: 1.35, col: 2, op: 0.86, delay: 0.14 }));
  p.push(box(186, 101.5, 4.6, 4.6, { col: 1, op: 0.96, delay: 0.16 }));
  p.push(line(194, 103.8, 216, 103.8, { sw: 1.35, col: 1, op: 0.86, delay: 0.2 }));

  // Wire diff: Bidirectional query (top, mint) & response (bottom, amber)
  p.push(line(239, 57, 268, 57, { sw: 1.35, col: 1, op: 0.9, delay: 0.16 }));
  p.push(line(238, 73, 267, 73, { sw: 1.35, col: 2, op: 0.92, delay: 0.2 }));

  // Right diff: Local AI Agent Bot (cx 312, morphs cleanly from PC monitor)
  p.push(line(312, 35, 312, 44, { sw: 1.35, col: 2, op: 0.94, delay: 0.18 }));
  p.push(box(309.5, 31.5, 5, 3.8, { col: 2, op: 1.0, beacon: 1, delay: 0.2 }));
  p.push(rect(294, 44, 36, 22, { sw: 1.4, col: 2, op: 0.95, delay: 0.22 }));
  p.push(box(290.5, 51, 3.5, 7, { col: 2, op: 0.78, delay: 0.24 }));
  p.push(box(330, 51, 3.5, 7, { col: 2, op: 0.78, delay: 0.24 }));
  p.push(box(303, 52.5, 4.2, 4.2, { col: 1, op: 1.0, delay: 0.26 }));
  p.push(box(316.8, 52.5, 4.2, 4.2, { col: 1, op: 1.0, delay: 0.26 }));
  p.push(rect(299, 70, 26, 16, { sw: 1.25, col: 0, op: 0.86, delay: 0.28 }));
  p.push(line(305, 76, 319, 76, { sw: 1.25, col: 1, op: 0.9, delay: 0.3 }));
  p.push(line(305, 81, 314, 81, { sw: 1.15, col: 2, op: 0.84, delay: 0.32 }));
  p.push(line(292, 95, 332, 95, { sw: 1.25, col: 0, op: 0.5, delay: 0.34 }));

  // Provenance rail (Official Sources -> AI with primary PDF URL, mint dashed)
  p.push(line(46, 116, 46, 144, { sw: 1.25, col: 1, op: 0.78, dashed: 1, delay: 0.36 }));
  p.push(line(46, 144, 312, 144, { sw: 1.25, col: 1, op: 0.78, dashed: 1, delay: 0.38 }));
  p.push(line(312, 144, 312, 118, { sw: 1.25, col: 1, op: 0.78, dashed: 1, delay: 0.4 }));

  return p;
}

function normalizePrimitives(list: RawPrim[]): CompiledPrim[] {
  return list.map((p) => {
    if (p.kind === 0) {
      return {
        kind: 0,
        x1: p.a,
        y1: p.b,
        x2: p.c,
        y2: p.d,
        tx: (p.a + p.c) * 0.5,
        ty: (p.b + p.d) * 0.5,
        len: Math.hypot(p.c - p.a, p.d - p.b),
        angle: Math.atan2(p.d - p.b, p.c - p.a),
        sw: p.sw ?? 1.25,
        col: p.col ?? 0,
        op: p.op ?? 0.9,
        dashed: p.dashed ?? 0,
        beacon: p.beacon ?? 0,
        delay: p.delay ?? 0,
      };
    }
    return {
      kind: p.kind,
      rx: p.a,
      ry: p.b,
      rw: p.c,
      rh: p.d,
      tx: p.a + p.c * 0.5,
      ty: p.b + p.d * 0.5,
      len: Math.hypot(p.c, p.d),
      angle: 0,
      sw: p.sw ?? 1.25,
      col: p.col ?? 0,
      op: p.op ?? 0.9,
      dashed: 0,
      beacon: p.beacon ?? 0,
      delay: p.delay ?? 0,
    };
  });
}

const COMPILED: Record<MobileFlowMode, CompiledPrim[]> = {
  pc: normalizePrimitives(buildPcPrimitives()),
  ai: normalizePrimitives(buildAiPrimitives()),
};

export function initMobileFlowCanvas(
  canvas: HTMLCanvasElement,
  initialMode: MobileFlowMode = 'pc',
  initialSkin: MobileFlowSkin = 'evergreen',
  councilCount = 72,
): MobileFlowController {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      setMode: () => {},
      getMode: () => initialMode,
      setSkin: () => {},
      destroy: () => {},
    };
  }

  const rand = mulberry32(20261209);
  const slots: Slot[] = [];
  for (let i = 0; i < POOL_SIZE; i++) {
    slots.push({
      rx: rand(),
      ry: rand(),
      colIdx: rand() < 0.5 ? 0 : rand() < 0.85 ? 1 : 2,
      bStyle: rand() < 0.2 ? 2 : rand() < 0.5 ? 3 : 0,
      size: 1.7 + rand() * 1.4,
      rot0: (rand() - 0.5) * 1.15,
      swirlSign: rand() < 0.5 ? 1 : -1,
      swirlAmp: 14 + rand() * 20,
      stagger: (i / POOL_SIZE) * 0.28,
      twPhase: rand() * Math.PI * 2,
    });
  }

  const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = reducedMq.matches;
  let currentMode: MobileFlowMode = initialMode;
  let prevMode: MobileFlowMode = initialMode;
  let currentSkin: MobileFlowSkin = initialSkin;
  let modeElapsed = MORPH_DURATION + 1.0;
  let simTime = 1.0;
  let rafId = 0;
  let lastTs = 0;
  let isVisible = true;
  let destroyed = false;
  let curBufW = 0;
  let curBufH = 0;

  const pal = (): Palette => PALETTES[currentSkin];

  function syncBackingStore(): void {
    const r = canvas.getBoundingClientRect();
    const cssW = r.width || LOGICAL_W;
    const cssH = r.height || LOGICAL_H;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const bufW = Math.max(1, Math.round(cssW * dpr));
    const bufH = Math.max(1, Math.round(cssH * dpr));
    if (bufW === curBufW && bufH === curBufH) return;
    curBufW = bufW;
    curBufH = bufH;
    canvas.width = bufW;
    canvas.height = bufH;
    ctx!.setTransform(bufW / LOGICAL_W, 0, 0, bufH / LOGICAL_H, 0, 0);
  }

  function drawVoxelBlock(
    x: number,
    y: number,
    size: number,
    colIdx: number,
    alpha: number,
    bStyle: 0 | 1 | 2 | 3,
  ): void {
    if (alpha <= 0.015) return;
    const g = ctx!;
    const p = pal();
    const col = p.colors[colIdx] || p.colors[0];
    const shade = p.shades[colIdx] || p.shades[0];
    const px = Math.round(x * 2) * 0.5;
    const py = Math.round(y * 2) * 0.5;
    const half = size * 0.5;

    if (bStyle === 2) {
      g.globalAlpha = alpha * 0.88;
      g.strokeStyle = col;
      g.lineWidth = 1.0;
      g.strokeRect(px - half, py - half, size, size);
      const core = Math.max(1.2, size * 0.28);
      g.globalAlpha = alpha * 0.5;
      g.fillStyle = col;
      g.fillRect(px - core * 0.5, py - core * 0.5, core, core);
      return;
    }

    if (bStyle === 1) {
      const aura = size + 3.4;
      g.globalAlpha = alpha * 0.16;
      g.fillStyle = col;
      g.fillRect(px - aura * 0.5, py - aura * 0.5, aura, aura);
      g.globalAlpha = alpha * 0.92;
      g.fillStyle = shade;
      g.fillRect(px - half, py - half, size, size);
      g.globalAlpha = alpha;
      g.fillStyle = col;
      g.fillRect(px - half, py - half, size, size * 0.72);
      return;
    }

    if (bStyle === 3) {
      g.globalAlpha = alpha * 0.84;
      g.fillStyle = shade;
      g.fillRect(px - half, py - half, size, size);
      g.globalAlpha = alpha * 0.96;
      g.fillStyle = col;
      g.fillRect(px - half, py - half, size, size * 0.62);
      return;
    }

    g.globalAlpha = alpha;
    g.fillStyle = col;
    g.fillRect(px - half, py - half, size, size);
  }

  function drawLabel(
    x: number,
    y: number,
    text: string,
    colIdx: number,
    alpha: number,
    size: number,
    jp: boolean,
    weight = 600,
    align: CanvasTextAlign = 'center',
  ): void {
    if (alpha <= 0.02) return;
    const g = ctx!;
    const p = pal();
    g.save();
    g.globalAlpha = alpha;
    g.font = jp
      ? `${weight} ${size}px 'Gen Interface JP', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', sans-serif`
      : `${weight} ${size}px 'JetBrains Mono', ui-monospace, monospace`;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.fillStyle = p.colors[colIdx] || p.colors[0];
    g.fillText(text, Math.round(x), Math.round(y));
    g.restore();
  }

  function drawArrowHead(x: number, y: number, dir: 'right' | 'left' | 'up', colIdx: number, alpha: number): void {
    if (alpha <= 0.02) return;
    const g = ctx!;
    const p = pal();
    g.save();
    g.globalAlpha = alpha;
    g.strokeStyle = p.colors[colIdx] || p.colors[0];
    g.lineWidth = 1.4;
    g.lineCap = 'square';
    g.beginPath();
    if (dir === 'right') {
      g.moveTo(x - 5, y - 3.5);
      g.lineTo(x, y);
      g.lineTo(x - 5, y + 3.5);
    } else if (dir === 'left') {
      g.moveTo(x + 5, y - 3.5);
      g.lineTo(x, y);
      g.lineTo(x + 5, y + 3.5);
    } else {
      g.moveTo(x - 3.5, y + 5);
      g.lineTo(x, y);
      g.lineTo(x + 3.5, y + 5);
    }
    g.stroke();
    g.restore();
  }

  function drawPrimitive(it: CompiledPrim, x: number, y: number, formT: number, rot0: number): void {
    if (formT <= 0.01) return;
    const g = ctx!;
    const p = pal();
    const col = p.colors[it.col] || p.colors[0];
    g.save();
    g.lineCap = 'square';
    g.lineJoin = 'miter';
    g.globalAlpha = it.op * formT;
    if (it.beacon && formT > 0.5) {
      g.shadowColor = p.glow;
      g.shadowBlur = 4.2 * smoothstep(0.5, 1, formT);
    }
    if (it.kind === 0) {
      const halfLen = it.len * 0.5 * (0.12 + 0.88 * easeOutCubic(formT));
      const ang = it.angle + rot0 * (1 - formT) * (1 - formT);
      const dx = Math.cos(ang) * halfLen;
      const dy = Math.sin(ang) * halfLen;
      g.strokeStyle = col;
      g.lineWidth = it.sw;
      g.setLineDash(it.dashed ? [3, 3.5] : []);
      g.beginPath();
      g.moveTo(x - dx, y - dy);
      g.lineTo(x + dx, y + dy);
      g.stroke();
    } else if (it.kind === 1) {
      const sc = 0.25 + 0.75 * easeOutCubic(formT);
      const w = (it.rw || 0) * sc;
      const h = (it.rh || 0) * sc;
      g.strokeStyle = col;
      g.lineWidth = it.sw;
      g.setLineDash([]);
      g.strokeRect(x - w * 0.5, y - h * 0.5, w, h);
    } else {
      const sc = 0.4 + 0.6 * easeOutCubic(formT);
      const w = (it.rw || 0) * sc;
      const h = (it.rh || 0) * sc;
      g.fillStyle = col;
      g.fillRect(x - w * 0.5, y - h * 0.5, w, h);
    }
    g.restore();
  }

  function renderDiffOverlay(mode: MobileFlowMode, alpha: number, yShift: number, animatePackets: boolean): void {
    if (alpha <= 0.015) return;

    if (mode === 'pc') {
      drawLabel(312, 16 + yShift, 'PC 全画面', 1, 0.98 * alpha, 10, true, 700);
      drawLabel(180, 128 + yShift, '4列横断線表', 3, 0.9 * alpha, 9, true, 500);
      drawLabel(312, 108 + yShift, '線表 · 図版', 3, 0.86 * alpha, 8.8, true, 500);
      drawLabel(180, 160 + yShift, '判断や引用の際は公式PDF原本へ', 2, 0.94 * alpha, 9.5, true, 600);

      drawArrowHead(269, 65, 'right', 1, 0.92 * alpha);
      drawArrowHead(46, 117, 'up', 2, 0.92 * alpha);

      if (animatePackets) {
        const tOut = (simTime * 0.52 + 0.35) % 1;
        drawVoxelBlock(lerp(240, 265, tOut), 65, 3.8, 1, 0.96 * alpha, 1);
        const tRet = (simTime * 0.26) % 1;
        drawVoxelBlock(lerp(309, 49, tRet), 144, 3.6, 2, 0.92 * alpha, 3);
      }
    } else {
      drawLabel(312, 16 + yShift, '手元の AI', 2, 0.98 * alpha, 10, true, 700);
      drawLabel(180, 120 + yShift, '/mcp · /llms.txt', 0, 0.84 * alpha, 9.2, false, 600);
      drawLabel(312, 108 + yShift, 'AI × 学内資料', 3, 0.88 * alpha, 8.8, true, 500);
      drawLabel(180, 160 + yShift, '公式PDFの一次URLを同梱', 1, 0.94 * alpha, 9.5, true, 600);

      drawArrowHead(238, 57, 'left', 1, 0.92 * alpha);
      drawArrowHead(268, 73, 'right', 2, 0.95 * alpha);
      drawArrowHead(312, 117, 'up', 1, 0.9 * alpha);

      if (animatePackets) {
        const cyc = (simTime * 0.4) % 1;
        if (cyc < 0.48) {
          const u = easeInOutCubic(cyc / 0.48);
          drawVoxelBlock(lerp(266, 241, u), 57, 3.8, 1, 0.96 * alpha, 1);
        } else {
          const u = easeInOutCubic((cyc - 0.48) / 0.52);
          drawVoxelBlock(lerp(240, 265, u), 73, 4.1, 2, 0.98 * alpha, 1);
        }
        const botPulse = 0.62 + 0.38 * Math.sin(simTime * 4.8);
        drawVoxelBlock(312, 33.4, 3.8, 2, botPulse * alpha, 1);

        const tCit = (simTime * 0.26) % 1;
        drawVoxelBlock(lerp(49, 309, tCit), 144, 3.6, 1, 0.88 * alpha, 3);
      }
    }
  }

  function renderSharedOverlay(): void {
    // Anchored backbone labels (stay rock-steady across PC <-> AI switch)
    drawLabel(46, 16, '一次資料', 0, 0.88, 10, true, 700);
    drawLabel(180, 16, 'あ ら ま し', 1, 0.98, 10.5, true, 700);
    drawLabel(46, 98, `${councilCount}会議体`, 3, 0.84, 8.8, true, 500);

    // Left -> Center arrow + continuous live packet
    drawArrowHead(119, 65, 'right', 1, 0.9);
    if (!reducedMotion) {
      const tIn = (simTime * 0.5) % 1;
      drawVoxelBlock(lerp(82, 115, tIn), 65, 3.6, 1, 0.95, 1);
      const pulse = 0.68 + 0.32 * Math.sin(simTime * 4.0);
      drawVoxelBlock(214, 75, 4.0, 2, pulse, 1);
    }
  }

  function renderFrame(): void {
    if (destroyed) return;
    syncBackingStore();
    const g = ctx!;
    const p = pal();
    g.clearRect(0, 0, LOGICAL_W, LOGICAL_H);

    const fromItems = COMPILED[prevMode];
    const toItems = COMPILED[currentMode];
    const morphRaw = reducedMotion ? 1 : clamp(modeElapsed / MORPH_DURATION, 0, 1);
    const isMorphing = prevMode !== currentMode && morphRaw < 1;

    for (let i = 0; i < POOL_SIZE; i++) {
      const s = slots[i];
      const dxBase = (0.08 + s.rx * 0.84) * LOGICAL_W;
      const dyBase = (0.14 + s.ry * 0.7) * LOGICAL_H;
      const fIt = i < fromItems.length ? fromItems[i] : null;
      const tIt = i < toItems.length ? toItems[i] : null;

      if (!fIt && !tIt) {
        const ax = dxBase + Math.sin(simTime * 0.36 + s.twPhase) * 3.5;
        const ay = dyBase + Math.cos(simTime * 0.32 + s.twPhase) * 2.5;
        drawVoxelBlock(ax, ay, s.size, s.colIdx, p.ambientAlpha, s.bStyle);
        continue;
      }

      const fx = fIt ? fIt.tx : dxBase;
      const fy = fIt ? fIt.ty : dyBase;
      const tx = tIt ? tIt.tx : dxBase;
      const ty = tIt ? tIt.ty : dyBase;

      const isShared = fIt && tIt && Math.hypot(tx - fx, ty - fy) < 0.5 && fIt.kind === tIt.kind;
      if (isShared) {
        drawPrimitive(tIt, tx, ty, 1, 0);
        continue;
      }

      const stagger = tIt ? tIt.delay * 0.32 : s.stagger;
      const localU = easeInOutCubic(clamp((morphRaw - stagger) / (1 - stagger), 0, 1));
      const inv = 1 - localU;

      const dx = tx - fx;
      const dy = ty - fy;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = (-dy / dist) * s.swirlSign;
      const ny = (dx / dist) * s.swirlSign;
      const bend = s.swirlAmp * inv * localU * 2.1;
      const ctrlX = (fx + tx) * 0.5 + nx * bend;
      const ctrlY = (fy + ty) * 0.5 + ny * bend;

      const x = inv * inv * fx + 2 * inv * localU * ctrlX + localU * localU * tx;
      const y = inv * inv * fy + 2 * inv * localU * ctrlY + localU * localU * ty;

      if (fIt && prevMode !== currentMode && localU < 0.44) {
        drawPrimitive(fIt, x, y, 1 - smoothstep(0.0, 0.38, localU), s.rot0);
      }

      const midPeak = Math.sin(localU * Math.PI);
      const voxelAlpha = tIt
        ? clamp(midPeak * 0.94, 0, 0.96) * (1 - smoothstep(0.62, 0.96, localU))
        : lerp(0.66, p.ambientAlpha, localU);

      if (voxelAlpha > 0.02) {
        const colIdx = tIt ? tIt.col : s.colIdx;
        const bStyle: 0 | 1 | 2 | 3 = tIt && tIt.beacon ? 1 : tIt && tIt.kind === 1 ? 2 : s.bStyle;
        drawVoxelBlock(x, y, s.size * 1.18, colIdx, voxelAlpha, bStyle);
      }

      if (tIt) {
        const formT = prevMode === currentMode ? 1 : smoothstep(0.28, 0.96, localU);
        drawPrimitive(tIt, x, y, formT, s.rot0);
      }
    }

    // Shared rock-steady annotations
    g.save();
    renderSharedOverlay();
    g.restore();

    // Dynamic diff label cross-fade + packet stream
    g.save();
    if (isMorphing) {
      const outA = 1 - smoothstep(0.0, 0.28, morphRaw);
      const outShift = -5 * smoothstep(0.0, 0.28, morphRaw);
      renderDiffOverlay(prevMode, outA, outShift, false);

      const inA = smoothstep(0.46, 0.96, morphRaw);
      const inShift = 5 * (1 - smoothstep(0.46, 0.96, morphRaw));
      renderDiffOverlay(currentMode, inA, inShift, inA > 0.7 && !reducedMotion);
    } else {
      renderDiffOverlay(currentMode, 1, 0, !reducedMotion);
    }
    g.restore();
  }

  function tick(ts: number): void {
    rafId = 0;
    if (destroyed || document.hidden || !isVisible || reducedMotion) return;
    const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 1 / 60;
    lastTs = ts;
    simTime += dt;
    modeElapsed += dt;
    renderFrame();
    rafId = requestAnimationFrame(tick);
  }

  function startLoop(): void {
    if (destroyed || document.hidden || !isVisible || reducedMotion) return;
    if (!rafId) {
      lastTs = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  function stopLoop(): void {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
  }

  const onVisibility = (): void => {
    if (document.hidden) stopLoop();
    else if (isVisible) startLoop();
  };
  const onResize = (): void => {
    curBufW = 0;
    curBufH = 0;
    renderFrame();
  };
  const onReducedChange = (e: MediaQueryListEvent): void => {
    reducedMotion = e.matches;
    if (reducedMotion) {
      stopLoop();
      modeElapsed = MORPH_DURATION + 1.0;
      renderFrame();
    } else {
      startLoop();
    }
  };

  let io: IntersectionObserver | null = null;
  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver(
      (entries) => {
        isVisible = Boolean(entries[0]?.isIntersecting);
        if (isVisible) {
          curBufW = 0;
          curBufH = 0;
          renderFrame();
          startLoop();
        } else {
          stopLoop();
        }
      },
      { threshold: 0.02 },
    );
    io.observe(canvas);
  }

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('resize', onResize, { passive: true });
  reducedMq.addEventListener?.('change', onReducedChange);
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      if (!destroyed) {
        curBufW = 0;
        curBufH = 0;
        renderFrame();
      }
    });
  }

  renderFrame();
  startLoop();

  return {
    setMode(nextMode: MobileFlowMode): void {
      if (destroyed) return;
      const safe: MobileFlowMode = nextMode === 'ai' ? 'ai' : 'pc';
      if (safe !== currentMode) {
        prevMode = currentMode;
        currentMode = safe;
        modeElapsed = reducedMotion ? MORPH_DURATION + 1.0 : 0;
      }
      renderFrame();
      startLoop();
    },
    getMode(): MobileFlowMode {
      return currentMode;
    },
    setSkin(nextSkin: MobileFlowSkin): void {
      if (destroyed) return;
      currentSkin = nextSkin === 'paper' ? 'paper' : 'evergreen';
      renderFrame();
    },
    destroy(): void {
      destroyed = true;
      stopLoop();
      io?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      reducedMq.removeEventListener?.('change', onReducedChange);
    },
  };
}
