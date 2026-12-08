/**
 * Voxel Blueprint Motion — 図解ギャラリー選択レール用のライブ製図サムネイルエンジン
 *
 * Deep Pine Sumi (#091510) の製図盤上に、6図版それぞれの構造を
 * 2トーン・ボクセルと製図線・走査モーションでリアルタイム描画する。
 * 全カードを単一の rAF ループで駆動し、画面外・タブ非表示・省モーション設定を尊重する。
 */

export type BlueprintThumbKind = 'updates' | 'network' | 'archive' | 'matrix' | 'scatter' | 'register' | 'twins';

interface ThumbSlot {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  card: HTMLElement;
  kind: BlueprintThumbKind;
  hover: boolean;
}

export interface BlueprintThumbController {
  destroy: () => void;
  refresh: () => void;
}

const LOGICAL_W = 220;
const LOGICAL_H = 88;

const PAL = {
  gridDot: 'rgba(231, 238, 234, 0.10)',
  hairline: 'rgba(231, 238, 234, 0.12)',
  axis: 'rgba(231, 238, 234, 0.28)',
  cross: 'rgba(92, 196, 152, 0.45)',
  dimBody: '#365043',
  dimTop: '#567867',
  midBody: '#648575',
  midTop: '#95b9a7',
  hiBody: '#5cc498',
  hiTop: '#a7f3d5',
  amberBody: '#f59e0b',
  amberTop: '#fde08a',
  whiteBody: '#d5e2da',
  whiteTop: '#ffffff',
};

function drawVoxel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  body: string,
  top: string,
  alpha = 1,
) {
  if (alpha <= 0.02) return;
  const bx = Math.round(x * 2) * 0.5;
  const by = Math.round(y * 2) * 0.5;
  const th = Math.max(1.2, Math.round(h * 0.34 * 2) * 0.5);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = body;
  ctx.fillRect(bx, by, w, h);
  if (alpha > 0.22) {
    ctx.globalAlpha = Math.min(1, alpha * 0.94);
    ctx.fillStyle = top;
    ctx.fillRect(bx, by, w, th);
  }
}

function drawBlueprintFrame(ctx: CanvasRenderingContext2D, active: boolean) {
  // Subtle blueprint dot grid
  ctx.fillStyle = PAL.gridDot;
  for (let gx = 12; gx < LOGICAL_W; gx += 16) {
    for (let gy = 10; gy < LOGICAL_H; gy += 16) {
      ctx.fillRect(gx, gy, 1, 1);
    }
  }
  // Corner drafting ticks
  ctx.strokeStyle = active ? 'rgba(92, 196, 152, 0.55)' : 'rgba(231, 238, 234, 0.16)';
  ctx.lineWidth = 1;
  const m = 6;
  const t = 5;
  ctx.beginPath();
  ctx.moveTo(m, m + t); ctx.lineTo(m, m); ctx.lineTo(m + t, m);
  ctx.moveTo(LOGICAL_W - m - t, m); ctx.lineTo(LOGICAL_W - m, m); ctx.lineTo(LOGICAL_W - m, m + t);
  ctx.moveTo(m, LOGICAL_H - m - t); ctx.lineTo(m, LOGICAL_H - m); ctx.lineTo(m + t, LOGICAL_H - m);
  ctx.moveTo(LOGICAL_W - m - t, LOGICAL_H - m); ctx.lineTo(LOGICAL_W - m, LOGICAL_H - m); ctx.lineTo(LOGICAL_W - m, LOGICAL_H - m - t);
  ctx.stroke();
}

// 01: Recent Policy Activity & Update Log
function drawUpdates(ctx: CanvasRenderingContext2D, t: number, focus: number) {
  const baseY = 72;
  ctx.strokeStyle = PAL.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(18, baseY);
  ctx.lineTo(202, baseY);
  ctx.stroke();

  const heights = [18, 28, 22, 34, 24, 42, 30, 48];
  const barW = 14;
  const gap = 8;
  const startX = 24;
  const sweep = ((t * 0.45) % 1) * heights.length;

  heights.forEach((h, i) => {
    const x = startX + i * (barW + gap);
    const dist = Math.abs(sweep - i);
    const boost = Math.max(0, 1 - dist * 0.75) * (0.4 + 0.6 * focus);
    const isLatest = i === heights.length - 1;
    const bh = h + Math.sin(t * 2.2 + i * 0.7) * 2.2 + boost * 4;
    const rows = Math.max(2, Math.round(bh / 6));
    for (let r = 0; r < rows; r++) {
      const y = baseY - (r + 1) * 6 + 1;
      const isAmberTip = isLatest && r >= rows - 2;
      const isHi = r >= rows - 1 || i >= heights.length - 2;
      const body = isAmberTip ? PAL.amberBody : isHi ? PAL.hiBody : PAL.midBody;
      const top = isAmberTip ? PAL.amberTop : isHi ? PAL.hiTop : PAL.midTop;
      const a = isAmberTip ? 0.96 : (0.48 + 0.34 * focus + boost * 0.18);
      drawVoxel(ctx, x, y, barW, 4.5, body, top, Math.min(1, a));
    }
  });

  // Live pulse beacon on top of latest week
  const lx = startX + (heights.length - 1) * (barW + gap) + barW * 0.5;
  const ly = baseY - 54;
  const pulse = 0.5 + 0.5 * Math.sin(t * 4.2);
  ctx.globalAlpha = (0.18 + 0.22 * pulse) * (0.6 + 0.4 * focus);
  ctx.fillStyle = PAL.amberBody;
  ctx.fillRect(lx - 5, ly - 5, 10, 10);
  drawVoxel(ctx, lx - 2.5, ly - 2.5, 5, 5, PAL.amberBody, PAL.amberTop, 1);
  ctx.globalAlpha = 1;
}

// 02: Recent Policy Network (Semantic concept nodes + bridge links + amber rising pulse)
const NET_NODES = [
  { x: 46, y: 28, kind: 'mid', s: 5.2 },
  { x: 34, y: 58, kind: 'mid', s: 4.8 },
  { x: 84, y: 24, kind: 'hi', s: 5.8 },
  { x: 112, y: 44, kind: 'amber', s: 7.2 },
  { x: 78, y: 64, kind: 'hi', s: 5.6 },
  { x: 146, y: 26, kind: 'amber', s: 6.2 },
  { x: 174, y: 46, kind: 'hi', s: 5.4 },
  { x: 152, y: 66, kind: 'mid', s: 5.0 },
];

const NET_EDGES: [number, number, boolean][] = [
  [0, 2, false],
  [0, 1, false],
  [1, 4, false],
  [2, 3, true],
  [4, 3, true],
  [3, 5, true],
  [3, 6, true],
  [3, 7, false],
  [5, 6, false],
  [6, 7, false],
];

function drawNetwork(ctx: CanvasRenderingContext2D, t: number, focus: number) {
  // Subtle semantic zone frames (3x2 blueprint grid)
  ctx.save();
  ctx.strokeStyle = PAL.hairline;
  ctx.setLineDash([2, 3]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(76, 14); ctx.lineTo(76, 74);
  ctx.moveTo(144, 14); ctx.lineTo(144, 74);
  ctx.moveTo(18, 44); ctx.lineTo(202, 44);
  ctx.stroke();
  ctx.restore();

  // Co-occurrence edges
  NET_EDGES.forEach(([a, b, isHot], idx) => {
    const na = NET_NODES[a];
    const nb = NET_NODES[b];
    ctx.save();
    ctx.strokeStyle = isHot ? 'rgba(92, 196, 152, 0.56)' : 'rgba(231, 238, 234, 0.22)';
    ctx.lineWidth = isHot ? 1.3 : 0.9;
    ctx.globalAlpha = 0.52 + 0.42 * focus;
    ctx.beginPath();
    ctx.moveTo(na.x, na.y);
    ctx.lineTo(nb.x, nb.y);
    ctx.stroke();
    ctx.restore();

    // Traveling pulse on cross-zone bridge edges
    if (isHot) {
      const u = (t * 0.42 + idx * 0.27) % 1;
      const px = na.x + (nb.x - na.x) * u;
      const py = na.y + (nb.y - na.y) * u;
      drawVoxel(ctx, px - 1.8, py - 1.8, 3.6, 3.6, PAL.amberBody, PAL.amberTop, 0.72 + 0.28 * focus);
    }
  });

  // Concept voxel nodes + subtle breathing halo on central rising hub
  const hub = NET_NODES[3];
  const pulse = 0.5 + 0.5 * Math.sin(t * 3.4);
  ctx.save();
  ctx.strokeStyle = PAL.amberBody;
  ctx.lineWidth = 1;
  ctx.globalAlpha = (0.24 + 0.32 * pulse) * (0.6 + 0.4 * focus);
  const hr = 6.5 + pulse * 2.2;
  ctx.strokeRect(hub.x - hr, hub.y - hr, hr * 2, hr * 2);
  ctx.restore();

  NET_NODES.forEach((nd, i) => {
    const dx = Math.sin(t * 1.1 + i * 1.3) * 0.7;
    const dy = Math.cos(t * 1.0 + i * 1.7) * 0.6;
    const body = nd.kind === 'amber' ? PAL.amberBody : nd.kind === 'hi' ? PAL.hiBody : PAL.midBody;
    const top = nd.kind === 'amber' ? PAL.amberTop : nd.kind === 'hi' ? PAL.hiTop : PAL.midTop;
    drawVoxel(ctx, nd.x + dx - nd.s / 2, nd.y + dy - nd.s / 2, nd.s, nd.s, body, top, 0.72 + 0.28 * focus);
  });
  ctx.globalAlpha = 1;
}

// 03: Archive Map (26-year voxel skyline + vertical scanline)
function drawArchive(ctx: CanvasRenderingContext2D, t: number, focus: number) {
  const baseY = 72;
  const startX = 18;
  const cols = 22;
  const stepX = 8.4;

  ctx.strokeStyle = PAL.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(14, baseY);
  ctx.lineTo(206, baseY);
  ctx.stroke();

  // 2021 inflection dashed meridian
  const x2021 = startX + 16 * stepX;
  ctx.save();
  ctx.strokeStyle = PAL.cross;
  ctx.setLineDash([2, 2]);
  ctx.beginPath();
  ctx.moveTo(x2021, 16);
  ctx.lineTo(x2021, baseY);
  ctx.stroke();
  ctx.restore();

  const scanPos = ((t * 0.28) % 1) * cols;
  const profile = [2, 2, 3, 2, 3, 4, 3, 4, 4, 5, 4, 5, 5, 6, 5, 6, 8, 9, 10, 11, 11, 9];

  for (let c = 0; c < cols; c++) {
    const h = profile[c];
    const x = startX + c * stepX;
    const nearScan = Math.max(0, 1 - Math.abs(scanPos - c) * 0.45);
    for (let r = 0; r < h; r++) {
      const y = baseY - (r + 1) * 4.6 - 1;
      let body = PAL.dimBody;
      let top = PAL.dimTop;
      if (c >= 19 && r >= h - 2) {
        body = PAL.amberBody;
        top = PAL.amberTop;
      } else if (c >= 16 && r >= h - 4) {
        body = PAL.hiBody;
        top = PAL.hiTop;
      } else if (r >= Math.floor(h * 0.45)) {
        body = PAL.whiteBody;
        top = PAL.whiteTop;
      }
      const alpha = Math.min(1, 0.56 + 0.28 * focus + nearScan * 0.25);
      drawVoxel(ctx, x, y, 5.2, 3.6, body, top, alpha);
    }
  }

  // Moving scanline
  const sx = startX + scanPos * stepX;
  ctx.save();
  ctx.strokeStyle = 'rgba(92, 196, 152, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(sx, 14);
  ctx.lineTo(sx, baseY);
  ctx.stroke();
  ctx.restore();
  ctx.globalAlpha = 1;
}

// 03: Chronological Voxel Matrix (Diagonal era shift)
function drawMatrix(ctx: CanvasRenderingContext2D, t: number, focus: number) {
  const rows = 6;
  const cols = 14;
  const startX = 24;
  const startY = 16;
  const cw = 12.2;
  const rh = 9.5;
  const sweepCol = ((t * 0.36) % 1) * cols;

  for (let r = 0; r < rows; r++) {
    const y = startY + r * rh;
    ctx.strokeStyle = PAL.hairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(16, y + rh - 1);
    ctx.lineTo(204, y + rh - 1);
    ctx.stroke();

    const center = (r / (rows - 1)) * (cols - 3) + 1.2;
    for (let c = 0; c < cols; c++) {
      const d = Math.abs(c - center);
      if (d > 2.8) continue;
      const intensity = Math.max(0.2, 1 - d / 3.0);
      const scanBoost = Math.max(0, 1 - Math.abs(sweepCol - c) * 0.55);
      const isRecent = r >= 4 && c >= 9;
      const body = isRecent ? PAL.amberBody : intensity > 0.65 ? PAL.hiBody : PAL.midBody;
      const top = isRecent ? PAL.amberTop : intensity > 0.65 ? PAL.hiTop : PAL.midTop;
      const h = Math.max(3, (rh - 2.5) * (0.4 + 0.6 * intensity));
      const a = Math.min(1, 0.45 + intensity * 0.35 + focus * 0.15 + scanBoost * 0.22);
      drawVoxel(ctx, startX + c * cw, y + rh - 2 - h, cw - 3, h, body, top, a);
    }
  }

  // Crosshair cursor on sweeping diagonal cell
  const ac = Math.floor(sweepCol);
  const ar = Math.min(rows - 1, Math.floor((ac / cols) * rows));
  const rx = startX + ac * cw - 1.5;
  const ry = startY + ar * rh;
  ctx.strokeStyle = ar >= 4 ? PAL.amberBody : PAL.hiBody;
  ctx.lineWidth = 1.2;
  ctx.globalAlpha = 0.65 + 0.35 * focus;
  ctx.strokeRect(rx, ry, cw, rh - 1);
  ctx.globalAlpha = 1;
}

// 04: Vector Map (2D cluster constellation + moving reticle)
const SCATTER_CLUSTERS = [
  { x: 54, y: 32, r: 16, era: 0 },
  { x: 112, y: 28, r: 15, era: 1 },
  { x: 78, y: 60, r: 14, era: 2 },
  { x: 146, y: 56, r: 16, era: 3 },
  { x: 178, y: 30, r: 14, era: 4 },
];

const SCATTER_DOTS = SCATTER_CLUSTERS.flatMap((cl, ci) =>
  Array.from({ length: 7 }, (_, j) => {
    const ang = ci * 1.9 + j * 1.15;
    const rad = ((j * 7 + ci * 3) % 10) / 10 * cl.r;
    return {
      x: cl.x + Math.cos(ang) * rad,
      y: cl.y + Math.sin(ang) * rad * 0.72,
      era: cl.era,
      phase: ci * 1.3 + j * 0.8,
    };
  }),
);

function drawScatter(ctx: CanvasRenderingContext2D, t: number, focus: number) {
  // Subtle axes
  ctx.strokeStyle = PAL.hairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(LOGICAL_W * 0.5, 12); ctx.lineTo(LOGICAL_W * 0.5, LOGICAL_H - 12);
  ctx.moveTo(16, LOGICAL_H * 0.5); ctx.lineTo(LOGICAL_W - 16, LOGICAL_H * 0.5);
  ctx.stroke();

  // Dashed blueprint cluster frames
  ctx.save();
  ctx.setLineDash([2, 2]);
  SCATTER_CLUSTERS.forEach((cl) => {
    ctx.strokeStyle = cl.era === 4 ? 'rgba(245, 158, 11, 0.55)' : 'rgba(231, 238, 234, 0.16)';
    ctx.strokeRect(cl.x - cl.r, cl.y - cl.r * 0.75, cl.r * 2, cl.r * 1.5);
  });
  ctx.restore();

  const eraColors: [string, string][] = [
    [PAL.dimBody, PAL.dimTop],
    [PAL.midBody, PAL.midTop],
    [PAL.whiteBody, PAL.whiteTop],
    [PAL.hiBody, PAL.hiTop],
    [PAL.amberBody, PAL.amberTop],
  ];

  SCATTER_DOTS.forEach((d) => {
    const dx = Math.sin(t * 1.4 + d.phase) * 0.9;
    const dy = Math.cos(t * 1.2 + d.phase) * 0.7;
    const [b, tp] = eraColors[d.era];
    drawVoxel(ctx, d.x + dx - 2, d.y + dy - 2, 4, 4, b, tp, 0.68 + 0.28 * focus);
  });

  // Reticle gliding between clusters
  const cycle = (t * 0.26) % SCATTER_CLUSTERS.length;
  const idxA = Math.floor(cycle);
  const idxB = (idxA + 1) % SCATTER_CLUSTERS.length;
  const frac = cycle - idxA;
  const ease = frac < 0.7 ? 0 : (frac - 0.7) / 0.3;
  const smooth = ease * ease * (3 - 2 * ease);
  const rx = SCATTER_CLUSTERS[idxA].x + (SCATTER_CLUSTERS[idxB].x - SCATTER_CLUSTERS[idxA].x) * smooth;
  const ry = SCATTER_CLUSTERS[idxA].y + (SCATTER_CLUSTERS[idxB].y - SCATTER_CLUSTERS[idxA].y) * smooth;

  ctx.save();
  ctx.strokeStyle = PAL.cross;
  ctx.setLineDash([2, 2]);
  ctx.beginPath();
  ctx.moveTo(rx, 12); ctx.lineTo(rx, LOGICAL_H - 12);
  ctx.moveTo(16, ry); ctx.lineTo(LOGICAL_W - 16, ry);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = idxA === 4 ? PAL.amberBody : PAL.hiBody;
  ctx.lineWidth = 1.3;
  ctx.strokeRect(rx - 5, ry - 5, 10, 10);
  ctx.restore();
  ctx.globalAlpha = 1;
}

// 05: Register Shift (3 crossing trajectories + traveling voxel tracers)
function drawRegister(ctx: CanvasRenderingContext2D, t: number, focus: number) {
  const L = 20;
  const R = 200;
  const T = 16;
  const B = 72;

  ctx.strokeStyle = PAL.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(L, B); ctx.lineTo(R, B);
  ctx.stroke();

  const pts = 9;
  const delib = [0.68, 0.64, 0.58, 0.50, 0.44, 0.40, 0.36, 0.33, 0.30];
  const impl = [0.24, 0.30, 0.38, 0.48, 0.56, 0.64, 0.70, 0.78, 0.84];
  const aid = [0.05, 0.06, 0.07, 0.09, 0.12, 0.18, 0.32, 0.54, 0.74];

  const sx = (i: number) => L + (i / (pts - 1)) * (R - L);
  const sy = (v: number) => B - v * (B - T);

  const drawCurve = (vals: number[], col: string, top: string, dash: number[], phaseOffset: number) => {
    ctx.save();
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = 0.7 + 0.28 * focus;
    ctx.setLineDash(dash);
    ctx.beginPath();
    vals.forEach((v, i) => {
      const x = sx(i);
      const y = sy(v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Traveling tracer voxel
    const u = ((t * 0.32 + phaseOffset) % 1) * (pts - 1);
    const i0 = Math.floor(u);
    const i1 = Math.min(pts - 1, i0 + 1);
    const f = u - i0;
    const tx = sx(i0) + (sx(i1) - sx(i0)) * f;
    const ty = sy(vals[i0] + (vals[i1] - vals[i0]) * f);
    drawVoxel(ctx, tx - 2.6, ty - 2.6, 5.2, 5.2, col, top, 1);
  };

  drawCurve(delib, PAL.midBody, PAL.midTop, [3, 2.5], 0.0);
  drawCurve(impl, PAL.hiBody, PAL.hiTop, [], 0.33);
  drawCurve(aid, PAL.amberBody, PAL.amberTop, [], 0.66);
  ctx.globalAlpha = 1;
}

// 06: Cross-Jurisdiction Twins & Composition (Bridges + Stacked Voxel Bars)
function drawTwins(ctx: CanvasRenderingContext2D, t: number, focus: number) {
  // Left: Cross-jurisdiction bridges
  const ys = [24, 44, 64];
  ys.forEach((y, idx) => {
    ctx.strokeStyle = PAL.hairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(28, y);
    ctx.lineTo(104, y);
    ctx.stroke();

    drawVoxel(ctx, 20, y - 4, 8, 8, PAL.hiBody, PAL.hiTop, 0.78 + 0.2 * focus);
    drawVoxel(ctx, 104, y - 4, 8, 8, PAL.amberBody, PAL.amberTop, 0.78 + 0.2 * focus);

    // Moving signal packet
    const u = (t * 0.48 + idx * 0.31) % 1;
    const px = 30 + u * 70;
    drawVoxel(ctx, px - 2.5, y - 2.5, 5, 5, idx === 1 ? PAL.amberBody : PAL.hiBody, idx === 1 ? PAL.amberTop : PAL.hiTop, 0.95);
  });

  // Divider
  ctx.strokeStyle = PAL.hairline;
  ctx.beginPath();
  ctx.moveTo(124, 16);
  ctx.lineTo(124, 72);
  ctx.stroke();

  // Right: 4 era stacked voxel columns
  const cols = [
    { core: 7, other: 2, panel: 1 },
    { core: 6, other: 2, panel: 2 },
    { core: 4, other: 3, panel: 3 },
    { core: 3, other: 2, panel: 5 },
  ];
  const baseY = 72;
  cols.forEach((col, ci) => {
    const x = 136 + ci * 17;
    let r = 0;
    const pushSeg = (n: number, b: string, tp: string) => {
      for (let k = 0; k < n; k++) {
        const y = baseY - (r + 1) * 5.2;
        const wave = 0.82 + 0.18 * Math.sin(t * 2.4 + ci * 0.7 + r * 0.35);
        drawVoxel(ctx, x, y, 11, 3.8, b, tp, Math.min(1, wave * (0.68 + 0.32 * focus)));
        r++;
      }
    };
    pushSeg(col.core, PAL.midBody, PAL.midTop);
    pushSeg(col.other, PAL.hiBody, PAL.hiTop);
    pushSeg(col.panel, PAL.amberBody, PAL.amberTop);
  });
  ctx.globalAlpha = 1;
}

export function mountBlueprintThumbs(railRoot: HTMLElement): BlueprintThumbController {
  const prefersReduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const canvases = Array.from(railRoot.querySelectorAll<HTMLCanvasElement>('canvas[data-vg-thumb]'));
  const slots: ThumbSlot[] = [];

  function setupSlotDpr(slot: ThumbSlot) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    slot.canvas.width = Math.round(LOGICAL_W * dpr);
    slot.canvas.height = Math.round(LOGICAL_H * dpr);
    slot.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  canvases.forEach((canvas) => {
    const ctx = canvas.getContext('2d');
    const card = canvas.closest<HTMLElement>('.vg-shelf-card');
    const kind = canvas.getAttribute('data-vg-thumb') as BlueprintThumbKind | null;
    if (!ctx || !card || !kind) return;
    const slot: ThumbSlot = { canvas, ctx, card, kind, hover: false };
    setupSlotDpr(slot);
    card.addEventListener('mouseenter', () => {
      slot.hover = true;
    });
    card.addEventListener('mouseleave', () => {
      slot.hover = false;
    });
    slots.push(slot);
  });

  let destroyed = false;
  let rafId = 0;
  let visible = true;
  const start = performance.now();

  function renderFrame(now: number) {
    if (destroyed) return;
    const t = prefersReduced ? 1.8 : Math.max(0, (now - start) / 1000);

    for (const slot of slots) {
      const { ctx, kind, card } = slot;
      const isSelected = card.getAttribute('aria-selected') === 'true';
      const focus = isSelected ? 1 : slot.hover ? 0.72 : 0.28;

      ctx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
      drawBlueprintFrame(ctx, isSelected || slot.hover);

      if (kind === 'updates') drawUpdates(ctx, t, focus);
      else if (kind === 'network') drawNetwork(ctx, t, focus);
      else if (kind === 'archive') drawArchive(ctx, t, focus);
      else if (kind === 'matrix') drawMatrix(ctx, t, focus);
      else if (kind === 'scatter') drawScatter(ctx, t, focus);
      else if (kind === 'register') drawRegister(ctx, t, focus);
      else if (kind === 'twins') drawTwins(ctx, t, focus);
    }

    if (!prefersReduced && visible && !document.hidden) {
      rafId = requestAnimationFrame(renderFrame);
    } else {
      rafId = 0;
    }
  }

  function startLoop() {
    if (destroyed || rafId) return;
    rafId = requestAnimationFrame(renderFrame);
  }

  const onVisibility = () => {
    if (!document.hidden && visible) startLoop();
  };
  document.addEventListener('visibilitychange', onVisibility);

  let io: IntersectionObserver | null = null;
  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver(
      (entries) => {
        visible = entries.some((e) => e.isIntersecting);
        if (visible) startLoop();
      },
      { rootMargin: '120px 0px' },
    );
    io.observe(railRoot);
  }

  startLoop();

  return {
    refresh() {
      if (destroyed) return;
      slots.forEach(setupSlotDpr);
      if (prefersReduced) {
        renderFrame(performance.now());
      } else {
        startLoop();
      }
    },
    destroy() {
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
      io?.disconnect();
    },
  };
}
