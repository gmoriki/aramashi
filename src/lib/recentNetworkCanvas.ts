/**
 * 直近の論点ネットワーク — 有機的コンステレーション描画＆軽量物理エンジン
 *
 * 設計方針（Obsidian Graph / VOSviewer / NYT Graphics の知見を aramashi の静かな紙面美へ統合）:
 *   - 矩形ボックスや破線グリッド枠を排し、面積比の円形オーブ＋紙面ハロー付きフローティング書体で描画
 *   - 線の太さ・不透明度・グラデーションで共起の強さ（細い支線 ↔ 太い幹線）を直感的に可視化
 *   - テーマ領域はやわらかな放射状ミスト（アンビエント雲）で暗示し、ノードの動きに追従
 *   - リアルタイム減衰スプリング物理：ノードを掴んで動かすと近傍が柔らかく連動し、静止時は自動スリープ
 *   - モバイル幅でも横スクロール不要の全面オートフィット＋ズーム／パン／衝突回避ラベルLOD対応
 */

import type {
  VisualsNetworkNode,
  VisualsNetworkWindow,
  VisualsRecentNetwork,
} from './visualsGallery';

export type NetworkRoleFilter = 'rising' | 'bridge' | 'domain' | null;

export interface RecentNetworkMountOptions {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  network: VisualsRecentNetwork;
  onSelectChange: (state: {
    winKey: '3m' | '6m';
    win: VisualsNetworkWindow;
    filter: NetworkRoleFilter;
    hoverId: number | null;
    pinnedId: number | null;
  }) => void;
}

export interface RecentNetworkController {
  setWindow: (winKey: '3m' | '6m') => void;
  setFilter: (filter: NetworkRoleFilter) => void;
  pinNode: (nodeId: number | null) => void;
  clearSelection: () => void;
  zoomBy: (factor: number) => void;
  resetView: () => void;
  redraw: () => void;
  destroy: () => void;
}

interface SimNode {
  id: number;
  data: VisualsNetworkNode;
  x: number;
  y: number;
  vx: number;
  vy: number;
  homeX: number;
  homeY: number;
  r: number;
  degree: number;
  focusAlpha: number;
}

interface SimEdge {
  s: number;
  t: number;
  co: number;
  weight: number;
  strength: number; // normalized 0..1 within window
  isCrossGroup: boolean;
  bendDir: number;
}

interface NetPalette {
  isDark: boolean;
  haloBg: string;
  ink1: string;
  ink2: string;
  ink3: string;
  brand: string;
  brandLight: string;
  brandDeep: string;
  signal: string;
  signalLight: string;
  signalDeep: string;
  slate: string;
  slateLight: string;
  slateDeep: string;
  edgeNeutral: string;
  ringBg: string;
  zoneTints: string[];
}

function drawPillRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function getNetPalette(root: HTMLElement): NetPalette {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const cs = getComputedStyle(root);
  const g = (k: string, fb: string) => cs.getPropertyValue(k).trim() || fb;
  return {
    isDark,
    haloBg: isDark ? '#08140f' : '#f6f8f5',
    ink1: g('--vg-ink-1', isDark ? '#eef4f0' : '#171b18'),
    ink2: g('--vg-ink-2', isDark ? '#b6c2ba' : '#455249'),
    ink3: g('--vg-ink-3', isDark ? '#85948a' : '#5f6d63'),
    brand: isDark ? '#4ec995' : '#165940',
    brandLight: isDark ? '#7ee4ba' : '#217556',
    brandDeep: isDark ? '#32a374' : '#114833',
    signal: isDark ? '#f59e0b' : '#c2570a',
    signalLight: isDark ? '#fbbf24' : '#d96b18',
    signalDeep: isDark ? '#d97706' : '#9c4306',
    slate: isDark ? '#7c988a' : '#617a6d',
    slateLight: isDark ? '#97b2a4' : '#789284',
    slateDeep: isDark ? '#5d786a' : '#4a6256',
    edgeNeutral: isDark ? 'rgba(194, 218, 206, 1)' : 'rgba(38, 60, 49, 1)',
    ringBg: isDark ? '#08140f' : '#f6f8f5',
    zoneTints: isDark
      ? [
          'rgba(92, 196, 152, 0.11)',
          'rgba(245, 158, 11, 0.11)',
          'rgba(104, 168, 210, 0.10)',
          'rgba(148, 196, 166, 0.09)',
          'rgba(206, 178, 118, 0.09)',
          'rgba(164, 184, 174, 0.10)',
        ]
      : [
          'rgba(22, 89, 64, 0.068)',
          'rgba(180, 83, 9, 0.068)',
          'rgba(34, 96, 128, 0.062)',
          'rgba(45, 118, 86, 0.062)',
          'rgba(154, 114, 38, 0.060)',
          'rgba(72, 102, 88, 0.062)',
        ],
  };
}

export function mountRecentNetwork(opts: RecentNetworkMountOptions): RecentNetworkController {
  const { root, canvas, network, onSelectChange } = opts;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      setWindow: () => {},
      setFilter: () => {},
      pinNode: () => {},
      clearSelection: () => {},
      zoomBy: () => {},
      resetView: () => {},
      redraw: () => {},
      destroy: () => {},
    };
  }

  const prefersReduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  let winKey: '3m' | '6m' = '3m';
  let filter: NetworkRoleFilter = null;
  let hoverId: number | null = null;
  let pinnedId: number | null = null;
  let draggedId: number | null = null;
  let destroyed = false;

  // Responsive viewport dimensions (CSS px) & active window bounding box
  let viewW = 920;
  let viewH = 500;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let boundsCx = 0;
  let boundsCy = 0;
  let boundsRx = 0.86;
  let boundsRy = 0.80;

  let simNodes: SimNode[] = [];
  let simEdges: SimEdge[] = [];
  let adjMap: Map<number, { id: number; co: number; weight: number; strength: number }[]> = new Map();

  // Simulation loop state (auto-sleeps when settled)
  let rafId = 0;
  let simEnergy = 0;
  let pulsePhase = 0;
  let lastFrameTs = 0;

  function getWin(): VisualsNetworkWindow {
    return network.windows[winKey] || network.windows['3m'] || network.windows['6m'];
  }

  function computeNodeRadius(meetings: number, maxMeetings: number, isCompact: boolean): number {
    const t = Math.pow(Math.max(0.06, meetings / Math.max(2, maxMeetings)), 0.72);
    return isCompact ? 4.2 + t * 7.2 : 5.4 + t * 9.8;
  }

  function nodeMatchesFilter(nd: VisualsNetworkNode): boolean {
    if (!filter) return true;
    if (filter === 'rising') return nd.isRising;
    if (filter === 'bridge') return nd.isBridge;
    if (filter === 'domain') return !nd.isRising && !nd.isBridge;
    return true;
  }

  function measureViewport(): void {
    if (canvas.closest('.vg-plate-hidden')) return;
    const fsSection = canvas.closest('.vg-section.vg-is-fullscreen');
    const scrollBox = canvas.parentElement;
    if (scrollBox && scrollBox.clientWidth < 10) return;
    const availW = scrollBox ? Math.max(240, Math.floor(scrollBox.clientWidth)) : 920;
    const isNarrow = availW < 560;

    if (fsSection && scrollBox) {
      const availH = Math.floor(scrollBox.clientHeight);
      if (availH < 60) return;
      viewW = availW;
      viewH = availH;
      // In fullscreen, CSS `position: absolute; inset: 0; width: 100%; height: 100%`
      // owns the canvas box so inline pixel dimensions never fight flex layout.
      if (canvas.style.width) canvas.style.width = '';
      if (canvas.style.height) canvas.style.height = '';
    } else if (isNarrow) {
      viewW = availW;
      viewH = Math.round(Math.max(430, Math.min(500, availW * 1.26)));
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${viewH}px`;
    } else {
      viewW = availW;
      viewH = Math.round(Math.max(460, Math.min(540, availW * 0.54)));
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${viewH}px`;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2.4);
    const targetW = Math.round(viewW * dpr);
    const targetH = Math.round(viewH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Update node radii smoothly for current density
    const win = getWin();
    const maxM = Math.max(2, ...win.nodes.map((n) => n.meetings));
    for (const sn of simNodes) {
      sn.r = computeNodeRadius(sn.data.meetings, maxM, isNarrow);
    }
  }

  function worldToScreen(wx: number, wy: number): [number, number] {
    const isNarrow = viewW < 560;
    const padX = isNarrow ? 34 : 76;
    const padTop = isNarrow ? 26 : 36;
    const padBot = isNarrow ? 66 : 56;
    const spanX = Math.max(100, (viewW - padX * 2) * 0.5) / Math.max(0.45, boundsRx);
    const spanY = Math.max(100, (viewH - padTop - padBot) * 0.5) / Math.max(0.45, boundsRy);
    const cx = viewW * 0.5 + panX;
    const cy = padTop + (viewH - padTop - padBot) * 0.5 + panY;
    return [cx + (wx - boundsCx) * spanX * zoom, cy + (wy - boundsCy) * spanY * zoom];
  }

  function screenToWorld(sx: number, sy: number): [number, number] {
    const isNarrow = viewW < 560;
    const padX = isNarrow ? 34 : 76;
    const padTop = isNarrow ? 26 : 36;
    const padBot = isNarrow ? 66 : 56;
    const spanX = Math.max(100, (viewW - padX * 2) * 0.5) / Math.max(0.45, boundsRx);
    const spanY = Math.max(100, (viewH - padTop - padBot) * 0.5) / Math.max(0.45, boundsRy);
    const cx = viewW * 0.5 + panX;
    const cy = padTop + (viewH - padTop - padBot) * 0.5 + panY;
    return [boundsCx + (sx - cx) / (spanX * zoom), boundsCy + (sy - cy) / (spanY * zoom)];
  }

  function loadWindowData(animateBloom: boolean): void {
    const win = getWin();
    const maxM = Math.max(2, ...win.nodes.map((n) => n.meetings));
    const isNarrow = viewW < 560;

    const degCount = new Map<number, number>();
    let minW = Infinity;
    let maxW = -Infinity;
    for (const e of win.edges) {
      degCount.set(e.s, (degCount.get(e.s) || 0) + 1);
      degCount.set(e.t, (degCount.get(e.t) || 0) + 1);
      if (e.weight < minW) minW = e.weight;
      if (e.weight > maxW) maxW = e.weight;
    }
    const wSpan = Math.max(0.05, maxW - minW);

    simEdges = win.edges.map((e, idx) => ({
      s: e.s,
      t: e.t,
      co: e.co,
      weight: e.weight,
      strength: Math.max(0, Math.min(1, (e.weight - minW) / wSpan)),
      isCrossGroup: e.isCrossGroup,
      bendDir: idx % 2 === 0 ? 1 : -1,
    }));

    adjMap = new Map();
    for (const e of simEdges) {
      if (!adjMap.has(e.s)) adjMap.set(e.s, []);
      if (!adjMap.has(e.t)) adjMap.set(e.t, []);
      adjMap.get(e.s)!.push({ id: e.t, co: e.co, weight: e.weight, strength: e.strength });
      adjMap.get(e.t)!.push({ id: e.s, co: e.co, weight: e.weight, strength: e.strength });
    }

    if (win.nodes.length > 0) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const nd of win.nodes) {
        if (nd.x < minX) minX = nd.x;
        if (nd.x > maxX) maxX = nd.x;
        if (nd.y < minY) minY = nd.y;
        if (nd.y > maxY) maxY = nd.y;
      }
      boundsCx = (minX + maxX) * 0.5;
      boundsCy = (minY + maxY) * 0.5;
      boundsRx = Math.max(0.5, (maxX - minX) * 0.5);
      boundsRy = Math.max(0.5, (maxY - minY) * 0.5);
    }

    const bloom = animateBloom && !prefersReduced ? 0.85 : 1.0;
    simNodes = win.nodes.map((nd) => ({
      id: nd.id,
      data: nd,
      x: boundsCx + (nd.x - boundsCx) * bloom,
      y: boundsCy + (nd.y - boundsCy) * bloom,
      vx: 0,
      vy: 0,
      homeX: nd.x,
      homeY: nd.y,
      r: computeNodeRadius(nd.meetings, maxM, isNarrow),
      degree: degCount.get(nd.id) || 0,
      focusAlpha: 1,
    }));

    zoom = 1;
    panX = 0;
    panY = 0;
    simEnergy = animateBloom && !prefersReduced ? 0.9 : 0.02;
    notify();
    wakeLoop();
  }

  function notify(): void {
    onSelectChange({
      winKey,
      win: getWin(),
      filter,
      hoverId,
      pinnedId,
    });
  }

  function stepPhysics(dtSec: number): boolean {
    const n = simNodes.length;
    if (n === 0) return false;
    const dt = Math.min(0.033, Math.max(0.008, dtSec));
    const stepScale = dt * 60;

    // 1. Soft tether to semantic home (stronger when idle, looser while dragging so graph feels supple!)
    const homeK = draggedId !== null ? 0.018 : 0.042;
    for (let i = 0; i < n; i++) {
      const a = simNodes[i];
      if (a.id === draggedId) continue;
      a.vx += (a.homeX - a.x) * homeK * stepScale;
      a.vy += (a.homeY - a.y) * homeK * stepScale;
    }

    // 2. Elastic edge springs (pulling a node gently tugs connected concepts along with it!)
    for (let k = 0; k < simEdges.length; k++) {
      const e = simEdges[k];
      const a = simNodes[e.s];
      const b = simNodes[e.t];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1e-4;
      const homeDist = Math.hypot(b.homeX - a.homeX, b.homeY - a.homeY) || 0.28;
      const stretch = dist - homeDist;
      const kSpring = (0.025 + e.strength * 0.055) * stepScale;
      const fx = (dx / dist) * stretch * kSpring;
      const fy = (dy / dist) * stretch * kSpring;
      if (a.id !== draggedId) {
        a.vx += fx;
        a.vy += fy;
      }
      if (b.id !== draggedId) {
        b.vx -= fx;
        b.vy -= fy;
      }
    }

    // 3. Soft short-range repulsion so nodes part smoothly around a dragged node
    for (let i = 0; i < n; i++) {
      const a = simNodes[i];
      for (let j = i + 1; j < n; j++) {
        const b = simNodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy + 1e-4;
        const minGap = 0.21;
        if (d2 < minGap * minGap) {
          const d = Math.sqrt(d2);
          const push = ((minGap - d) / minGap) * 0.032 * stepScale;
          const rx = (dx / d) * push;
          const ry = (dy / d) * push;
          if (a.id !== draggedId) {
            a.vx += rx;
            a.vy += ry;
          }
          if (b.id !== draggedId) {
            b.vx -= rx;
            b.vy -= ry;
          }
        }
      }
    }

    // Integrate with velvety damping
    const damp = Math.pow(0.82, stepScale);
    let totalSpeed = 0;
    for (let i = 0; i < n; i++) {
      const a = simNodes[i];
      if (a.id === draggedId) {
        a.vx = 0;
        a.vy = 0;
        continue;
      }
      a.vx *= damp;
      a.vy *= damp;
      a.x = Math.max(-1.08, Math.min(1.08, a.x + a.vx));
      a.y = Math.max(-1.04, Math.min(1.04, a.y + a.vy));
      totalSpeed += Math.hypot(a.vx, a.vy);
    }

    // Smooth focus alpha interpolation
    const focusId = draggedId !== null ? draggedId : pinnedId !== null ? pinnedId : hoverId;
    const nbrSet = new Set<number>();
    if (focusId !== null) {
      nbrSet.add(focusId);
      for (const nb of adjMap.get(focusId) || []) nbrSet.add(nb.id);
    }

    let alphaDelta = 0;
    const lerpK = prefersReduced ? 1 : Math.min(1, 0.22 * stepScale);
    for (let i = 0; i < n; i++) {
      const sn = simNodes[i];
      let targetA = 1;
      if (focusId !== null) {
        targetA = nbrSet.has(sn.id) ? 1 : 0.14;
      } else if (filter !== null) {
        targetA = nodeMatchesFilter(sn.data) ? 1 : 0.16;
      }
      const diff = targetA - sn.focusAlpha;
      sn.focusAlpha += diff * lerpK;
      alphaDelta += Math.abs(diff);
    }

    simEnergy = totalSpeed;
    const activePulse = focusId !== null && !prefersReduced;
    return totalSpeed > 0.0012 || alphaDelta > 0.008 || draggedId !== null || activePulse;
  }

  function nodeColorSet(nd: VisualsNetworkNode, pal: NetPalette): { main: string; light: string; deep: string } {
    if (nd.isRising) return { main: pal.signal, light: pal.signalLight, deep: pal.signalDeep };
    if (nd.isBridge) return { main: pal.brand, light: pal.brandLight, deep: pal.brandDeep };
    return { main: pal.slate, light: pal.slateLight, deep: pal.slateDeep };
  }

  function render(): void {
    if (destroyed) return;
    const pal = getNetPalette(root);
    ctx!.clearRect(0, 0, viewW, viewH);

    const focusId = draggedId !== null ? draggedId : pinnedId !== null ? pinnedId : hoverId;
    const nbrMap = new Map<number, { co: number; strength: number }>();
    if (focusId !== null) {
      for (const nb of adjMap.get(focusId) || []) {
        nbrMap.set(nb.id, { co: nb.co, strength: nb.strength });
      }
    }

    // Precompute screen positions
    const screenPos: [number, number][] = simNodes.map((sn) => worldToScreen(sn.x, sn.y));

    // =========================================================================
    // LAYER 1: Organic Ambient Territory Clouds (No rigid dashed boxes!)
    // =========================================================================
    const themes = network.themes || [];
    const themeGroups: Map<number, number[]> = new Map();
    for (let i = 0; i < simNodes.length; i++) {
      const ti = simNodes[i].data.themeIdx;
      if (!themeGroups.has(ti)) themeGroups.set(ti, []);
      themeGroups.get(ti)!.push(i);
    }

    const cloudMeta: { ti: number; label: string; cx: number; cy: number; radius: number }[] = [];
    ctx!.save();
    const mistDim = focusId !== null ? 0.32 : 1;
    themeGroups.forEach((idxs, ti) => {
      if (idxs.length === 0) return;
      let cx = 0;
      let cy = 0;
      for (const i of idxs) {
        cx += screenPos[i][0];
        cy += screenPos[i][1];
      }
      cx /= idxs.length;
      cy /= idxs.length;

      let spread = 64;
      for (const i of idxs) {
        const d = Math.hypot(screenPos[i][0] - cx, screenPos[i][1] - cy);
        if (d + 46 > spread) spread = d + 46;
      }
      const radius = Math.min(Math.max(viewW, viewH) * 0.34, Math.max(76, spread * 0.88));
      const tint = pal.zoneTints[ti % pal.zoneTints.length];
      const grad = ctx!.createRadialGradient(cx, cy, radius * 0.06, cx, cy, radius);
      grad.addColorStop(0, tint);
      grad.addColorStop(0.62, tint.replace(/[\d.]+\)$/, '0.022)'));
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx!.globalAlpha = mistDim;
      ctx!.fillStyle = grad;
      ctx!.beginPath();
      ctx!.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx!.fill();

      const th = themes[ti];
      if (th && viewW >= 500 && idxs.length >= 2) {
        cloudMeta.push({ ti, label: th.label, cx, cy, radius });
      }
    });
    ctx!.restore();

    // =========================================================================
    // LAYER 2: Weighted Curved Edges (Thickness + Opacity + Color Gradient)
    // =========================================================================
    ctx!.save();
    ctx!.lineCap = 'round';
    const activeEdgeLabels: { mx: number; my: number; txt: string; col: string }[] = [];

    // Draw weaker edges first, strongest arteries on top
    const edgeOrder = simEdges.map((_, i) => i).sort((a, b) => simEdges[a].strength - simEdges[b].strength);
    for (const idx of edgeOrder) {
      const e = simEdges[idx];
      const pa = screenPos[e.s];
      const pb = screenPos[e.t];
      const na = simNodes[e.s];
      const nb = simNodes[e.t];
      if (!pa || !pb || !na || !nb) continue;

      const touchesFocus = focusId !== null && (e.s === focusId || e.t === focusId);
      const filterBoth = filter !== null && nodeMatchesFilter(na.data) && nodeMatchesFilter(nb.data);
      const filterOne = filter !== null && (nodeMatchesFilter(na.data) || nodeMatchesFilter(nb.data));

      const ca = nodeColorSet(na.data, pal).main;
      const cb = nodeColorSet(nb.data, pal).main;

      const dx = pb[0] - pa[0];
      const dy = pb[1] - pa[1];
      const dist = Math.hypot(dx, dy) || 1;
      const bend = e.bendDir * Math.min(34, dist * (0.11 + (1 - e.strength) * 0.05));
      const cpx = (pa[0] + pb[0]) * 0.5 - (dy / dist) * bend;
      const cpy = (pa[1] + pb[1]) * 0.5 + (dx / dist) * bend;

      let alpha: number;
      let lineW: number;
      if (focusId !== null) {
        if (touchesFocus) {
          alpha = 0.56 + e.strength * 0.36;
          lineW = 1.6 + e.strength * 2.8;
        } else {
          alpha = 0.045;
          lineW = 0.75;
        }
      } else if (filter !== null) {
        alpha = filterBoth ? 0.34 + e.strength * 0.42 : filterOne ? 0.14 + e.strength * 0.16 : 0.04;
        lineW = 0.9 + e.strength * 2.4;
      } else {
        // High-contrast, instantly readable connection strength: whisper hairlines vs bold luminous arteries
        const baseA = pal.isDark ? 0.17 : 0.14;
        const maxA = pal.isDark ? 0.76 : 0.68;
        alpha = baseA + Math.pow(e.strength, 1.15) * (maxA - baseA);
        lineW = 0.75 + Math.pow(e.strength, 1.25) * 3.05;
      }

      const strokeGrad = ctx!.createLinearGradient(pa[0], pa[1], pb[0], pb[1]);
      if (touchesFocus || e.strength >= 0.36 || filterBoth) {
        strokeGrad.addColorStop(0, ca);
        strokeGrad.addColorStop(1, cb);
      } else {
        strokeGrad.addColorStop(0, pal.edgeNeutral);
        strokeGrad.addColorStop(1, pal.edgeNeutral);
      }

      // Soft outer glow on strong arteries or focused links
      if ((touchesFocus || (focusId === null && e.strength > 0.58)) && lineW >= 2.0) {
        ctx!.globalAlpha = touchesFocus ? 0.17 : 0.085;
        ctx!.strokeStyle = strokeGrad;
        ctx!.lineWidth = lineW + 4.2;
        ctx!.beginPath();
        ctx!.moveTo(pa[0], pa[1]);
        ctx!.quadraticCurveTo(cpx, cpy, pb[0], pb[1]);
        ctx!.stroke();
      }

      ctx!.globalAlpha = alpha;
      ctx!.strokeStyle = strokeGrad;
      ctx!.lineWidth = lineW;
      ctx!.beginPath();
      ctx!.moveTo(pa[0], pa[1]);
      ctx!.quadraticCurveTo(cpx, cpy, pb[0], pb[1]);
      ctx!.stroke();

      // Gentle traveling luminous pulse along focused edges + co-occurrence badge
      if (touchesFocus) {
        const focusNode = simNodes[focusId];
        const pulseCol = focusNode ? nodeColorSet(focusNode.data, pal).light : pal.brandLight;
        if (!prefersReduced) {
          const u = (pulsePhase * (0.42 + e.strength * 0.25) + idx * 0.19) % 1;
          const t = e.s === focusId ? u : 1 - u;
          const inv = 1 - t;
          const px = inv * inv * pa[0] + 2 * inv * t * cpx + t * t * pb[0];
          const py = inv * inv * pa[1] + 2 * inv * t * cpy + t * t * pb[1];
          ctx!.globalAlpha = 0.92;
          ctx!.fillStyle = pulseCol;
          ctx!.beginPath();
          ctx!.arc(px, py, 2.0 + e.strength * 1.0, 0, Math.PI * 2);
          ctx!.fill();
        }
        if (activeEdgeLabels.length < 5 && dist >= 56) {
          const mx = 0.25 * pa[0] + 0.5 * cpx + 0.25 * pb[0];
          const my = 0.25 * pa[1] + 0.5 * cpy + 0.25 * pb[1];
          activeEdgeLabels.push({
            mx,
            my,
            txt: `${e.co}件`,
            col: focusNode ? nodeColorSet(focusNode.data, pal).main : pal.brand,
          });
        }
      }
    }
    ctx!.restore();

    // =========================================================================
    // LAYER 3: Luminous Circular Nodes (Size = Meeting Volume, Color = Role)
    // =========================================================================
    const drawOrder = simNodes.map((_, i) => i).sort((a, b) => {
      const rank = (i: number) => {
        const sn = simNodes[i];
        if (sn.id === focusId) return 4;
        if (nbrMap.has(sn.id)) return 3;
        if (sn.data.isRising) return 2;
        if (sn.data.isBridge) return 1;
        return 0;
      };
      return rank(a) - rank(b) || simNodes[a].r - simNodes[b].r;
    });

    ctx!.save();
    for (const i of drawOrder) {
      const sn = simNodes[i];
      const [sx, sy] = screenPos[i];
      const isFocused = focusId === sn.id;
      const isNeighbor = nbrMap.has(sn.id);
      const r = sn.r * Math.pow(zoom, 0.35) * (isFocused ? 1.14 : 1);
      const cols = nodeColorSet(sn.data, pal);

      // Soft ambient glow for rising hubs, dark-mode nodes & focused node
      if ((sn.data.isRising || isFocused || pal.isDark) && sn.focusAlpha > 0.3) {
        const pulse = isFocused && !prefersReduced ? 1 + 0.08 * Math.sin(pulsePhase * 4.2) : 1;
        const auraR = (r + (isFocused ? 11 : sn.data.isRising ? 6.5 : 5)) * pulse;
        const auraGrad = ctx!.createRadialGradient(sx, sy, r * 0.5, sx, sy, auraR);
        auraGrad.addColorStop(0, cols.main);
        auraGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx!.globalAlpha = sn.focusAlpha * (isFocused ? 0.34 : sn.data.isRising ? 0.20 : 0.12);
        ctx!.fillStyle = auraGrad;
        ctx!.beginPath();
        ctx!.arc(sx, sy, auraR, 0, Math.PI * 2);
        ctx!.fill();
      }

      // Fine orbit halo for cross-jurisdiction bridge hubs
      if (sn.data.isBridge && sn.focusAlpha > 0.3) {
        ctx!.globalAlpha = sn.focusAlpha * (isFocused ? 0.78 : 0.34);
        ctx!.strokeStyle = cols.main;
        ctx!.lineWidth = isFocused ? 1.35 : 0.95;
        ctx!.beginPath();
        ctx!.arc(sx, sy, r + 3.2, 0, Math.PI * 2);
        ctx!.stroke();
      }

      // Crisp paper ring separation around node
      ctx!.globalAlpha = sn.focusAlpha;
      ctx!.fillStyle = pal.ringBg;
      ctx!.beginPath();
      ctx!.arc(sx, sy, r + 1.6, 0, Math.PI * 2);
      ctx!.fill();

      // Satin-editorial flat ink disc (quiet, refined — no 3D marble glare)
      const satinGrad = ctx!.createLinearGradient(sx, sy - r, sx, sy + r);
      satinGrad.addColorStop(0, cols.light);
      satinGrad.addColorStop(0.55, cols.main);
      satinGrad.addColorStop(1, cols.deep);
      ctx!.fillStyle = satinGrad;
      ctx!.beginPath();
      ctx!.arc(sx, sy, r, 0, Math.PI * 2);
      ctx!.fill();

      // Show meeting count ONLY on focused orb (keeps idle constellation calm and sculptural)
      if (isFocused && r >= 9.5) {
        ctx!.globalAlpha = 0.96;
        ctx!.font = `700 ${Math.round(Math.min(11, Math.max(8.5, r * 0.72)))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx!.fillStyle = pal.isDark && sn.data.isRising ? '#1b1305' : '#fbfcfa';
        ctx!.textAlign = 'center';
        ctx!.textBaseline = 'middle';
        ctx!.fillText(String(sn.data.meetings), sx, sy + 0.5);
      }

      // Focus selection crisp ring
      if (isFocused || isNeighbor) {
        ctx!.globalAlpha = isFocused ? 0.94 : 0.55;
        ctx!.strokeStyle = cols.main;
        ctx!.lineWidth = isFocused ? 1.85 : 1.15;
        ctx!.beginPath();
        ctx!.arc(sx, sy, r + (isFocused ? 5.2 : 3.0), 0, Math.PI * 2);
        ctx!.stroke();
      }
    }
    ctx!.restore();

    // =========================================================================
    // LAYER 4: Borderless Cartographic Labels with 4-Quadrant Orb+Label Avoidance
    // =========================================================================
    const labelPriority = simNodes.map((_, i) => i).sort((a, b) => {
      const sa = simNodes[a];
      const sb = simNodes[b];
      const pa = sa.id === focusId ? 1000 : nbrMap.has(sa.id) ? 500 : (sa.data.isRising ? 30 : 0) + sa.data.meetings * 8 + sa.degree * 2;
      const pb = sb.id === focusId ? 1000 : nbrMap.has(sb.id) ? 500 : (sb.data.isRising ? 30 : 0) + sb.data.meetings * 8 + sb.degree * 2;
      return pb - pa;
    });

    const isNarrow = viewW < 560;
    const placedLabels: { x0: number; y0: number; x1: number; y1: number }[] = [
      // Reserve bottom-left hint pill & bottom-right zoom pill so labels never slide underneath them
      { x0: 0, y0: viewH - 36, x1: isNarrow ? 156 : 190, y1: viewH },
      { x0: viewW - 122, y0: viewH - 42, x1: viewW, y1: viewH },
    ];
    const nodeRadii = simNodes.map((sn) => sn.r * Math.pow(zoom, 0.35) * (sn.id === focusId ? 1.14 : 1));

    function rectHitsOtherOrb(
      rect: { x0: number; y0: number; x1: number; y1: number },
      selfIdx: number,
      margin = 2.5,
    ): boolean {
      for (let j = 0; j < simNodes.length; j++) {
        if (j === selfIdx) continue;
        if (focusId !== null && simNodes[j].focusAlpha < 0.25) continue;
        const [ox, oy] = screenPos[j];
        const or = nodeRadii[j] + margin;
        const cx = Math.max(rect.x0, Math.min(ox, rect.x1));
        const cy = Math.max(rect.y0, Math.min(oy, rect.y1));
        if ((ox - cx) * (ox - cx) + (oy - cy) * (oy - cy) < or * or) return true;
      }
      return false;
    }

    function rectHitsLabels(rect: { x0: number; y0: number; x1: number; y1: number }): boolean {
      return placedLabels.some((p) => rect.x0 < p.x1 && rect.x1 > p.x0 && rect.y0 < p.y1 && rect.y1 > p.y0);
    }

    ctx!.save();
    ctx!.textAlign = 'center';
    ctx!.textBaseline = 'top';
    ctx!.lineJoin = 'round';
    ctx!.miterLimit = 2;

    for (const i of labelPriority) {
      const sn = simNodes[i];
      if (sn.focusAlpha < 0.22 && focusId !== null) continue;
      const [sx, sy] = screenPos[i];
      const isFocused = sn.id === focusId;
      const isNeighbor = nbrMap.has(sn.id);
      const r = nodeRadii[i];

      const baseSize = isNarrow ? 10.5 : viewW > 1100 ? 12.2 : 11.4;
      const fontSz = isFocused
        ? baseSize + 2.2
        : sn.data.isRising || sn.data.meetings >= 6
          ? baseSize + 0.8
          : isNeighbor
            ? baseSize + 0.4
            : baseSize - 0.4;
      const weight = isFocused || sn.data.isRising || sn.data.meetings >= 6 ? '700' : isNeighbor || sn.data.isBridge ? '600' : '500';
      ctx!.font = `${weight} ${fontSz.toFixed(1)}px "Gen Interface JP", "Hiragino Sans", sans-serif`;

      const tw = ctx!.measureText(sn.data.term).width;
      const th = fontSz + 2;
      const pad = isNarrow && zoom < 1.15 ? 2.5 : 2;
      const gap = 4.5;

      // 6 candidate anchors: below, above, right, left, high-above, low-below
      const candidates: { lx: number; ly: number }[] = [
        { lx: sx, ly: sy + r + gap },
        { lx: sx, ly: sy - r - th - gap },
        { lx: sx + r + gap + tw * 0.5, ly: sy - th * 0.5 },
        { lx: sx - r - gap - tw * 0.5, ly: sy - th * 0.5 },
        { lx: sx, ly: sy - r - th - gap - 8 },
        { lx: sx, ly: sy + r + gap + 8 },
      ];

      let chosen: { lx: number; ly: number; rect: { x0: number; y0: number; x1: number; y1: number } } | null = null;
      let fallbackCleanLabel: { lx: number; ly: number; rect: { x0: number; y0: number; x1: number; y1: number } } | null = null;

      for (const cand of candidates) {
        const lx = Math.max(tw * 0.5 + 8, Math.min(viewW - tw * 0.5 - 8, cand.lx));
        const ly = Math.max(6, Math.min(viewH - th - 6, cand.ly));
        const rect = { x0: lx - tw * 0.5 - pad, y0: ly - pad, x1: lx + tw * 0.5 + pad, y1: ly + th + pad };
        const hitsLab = rectHitsLabels(rect);
        const hitsOrb = rectHitsOtherOrb(rect, i, 2);
        if (!hitsLab && !hitsOrb) {
          chosen = { lx, ly, rect };
          break;
        }
        if (!hitsLab && !fallbackCleanLabel) {
          fallbackCleanLabel = { lx, ly, rect };
        }
      }

      if (!chosen) {
        if (isFocused || isNeighbor) {
          const lx = Math.max(tw * 0.5 + 8, Math.min(viewW - tw * 0.5 - 8, sx));
          const ly = sy + r + gap + th < viewH - 6 ? sy + r + gap : Math.max(6, sy - r - th - gap);
          chosen = fallbackCleanLabel || {
            lx,
            ly,
            rect: { x0: lx - tw * 0.5 - pad, y0: ly - pad, x1: lx + tw * 0.5 + pad, y1: ly + th + pad },
          };
        } else if (fallbackCleanLabel && (!isNarrow || sn.data.meetings >= 5 || sn.data.isRising)) {
          chosen = fallbackCleanLabel;
        } else {
          continue;
        }
      }

      placedLabels.push(chosen.rect);

      ctx!.globalAlpha = Math.min(1, sn.focusAlpha * (isFocused || isNeighbor || sn.data.isRising ? 1 : 0.92));
      ctx!.strokeStyle = pal.haloBg;
      ctx!.lineWidth = 4.4;
      ctx!.strokeText(sn.data.term, chosen.lx, chosen.ly);

      const cols = nodeColorSet(sn.data, pal);
      ctx!.fillStyle = isFocused
        ? cols.main
        : sn.data.isRising || sn.data.isBridge || isNeighbor
          ? pal.ink1
          : pal.ink2;
      ctx!.fillText(sn.data.term, chosen.lx, chosen.ly);
    }

    // Whisper-quiet territory captions placed ONLY where completely clear of all orbs & labels
    if (cloudMeta.length > 0) {
      ctx!.font = '600 10px "Gen Interface JP", "Hiragino Sans", sans-serif';
      ctx!.textAlign = 'center';
      ctx!.textBaseline = 'middle';
      for (const cm of cloudMeta) {
        const tw = ctx!.measureText(cm.label).width;
        const th = 12;
        const vx = cm.cx - viewW * 0.5;
        const vy = cm.cy - viewH * 0.5;
        const vd = Math.hypot(vx, vy) || 1;
        const radialOffsets = [0.68, 0.85, 0.52];
        for (const mult of radialOffsets) {
          const lx = Math.max(tw * 0.5 + 14, Math.min(viewW - tw * 0.5 - 14, cm.cx + (vx / vd) * Math.min(cm.radius * mult, 118)));
          const ly = Math.max(16, Math.min(viewH - 34, cm.cy + (vy / vd) * Math.min(cm.radius * mult, 86)));
          const rect = { x0: lx - tw * 0.5 - 6, y0: ly - th * 0.5 - 4, x1: lx + tw * 0.5 + 6, y1: ly + th * 0.5 + 4 };
          if (!rectHitsLabels(rect) && !rectHitsOtherOrb(rect, -1, 10)) {
            placedLabels.push(rect);
            ctx!.globalAlpha = focusId !== null ? 0.22 : 0.56;
            ctx!.fillStyle = pal.ink3;
            ctx!.fillText(cm.label, lx, ly);
            break;
          }
        }
      }
    }

    // Active co-occurrence count micro-pills along focused edges (collision-checked against orbs & labels!)
    if (activeEdgeLabels.length > 0) {
      ctx!.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx!.textAlign = 'center';
      ctx!.textBaseline = 'middle';
      const placedPills: { x: number; y: number; w: number; h: number }[] = [];
      for (const lb of activeEdgeLabels) {
        const tw = ctx!.measureText(lb.txt).width + 10;
        const bh = 15;
        let bx = lb.mx;
        let by = lb.my;
        let clean = false;
        const nudges: [number, number][] = [
          [0, 0],
          [0, -14],
          [0, 14],
          [16, 0],
          [-16, 0],
        ];
        for (const [ox, oy] of nudges) {
          const tx = lb.mx + ox;
          const ty = lb.my + oy;
          const rect = { x0: tx - tw * 0.5 - 2, y0: ty - bh * 0.5 - 2, x1: tx + tw * 0.5 + 2, y1: ty + bh * 0.5 + 2 };
          const hitPill = placedPills.some(
            (p) => Math.abs(p.x - tx) < (p.w + tw) * 0.5 + 3 && Math.abs(p.y - ty) < (p.h + bh) * 0.5 + 3,
          );
          if (!hitPill && !rectHitsLabels(rect) && !rectHitsOtherOrb(rect, -1, 3)) {
            bx = tx;
            by = ty;
            clean = true;
            break;
          }
        }
        if (!clean) continue;
        placedPills.push({ x: bx, y: by, w: tw, h: bh });
        ctx!.globalAlpha = 0.96;
        ctx!.fillStyle = pal.haloBg;
        drawPillRect(ctx!, bx - tw / 2, by - bh / 2, tw, bh, 7);
        ctx!.fill();
        ctx!.strokeStyle = lb.col;
        ctx!.lineWidth = 1;
        ctx!.stroke();
        ctx!.fillStyle = lb.col;
        ctx!.fillText(lb.txt, bx, by + 0.5);
      }
    }
    ctx!.restore();
  }

  function frame(now: number): void {
    rafId = 0;
    if (destroyed) return;
    const dt = lastFrameTs ? (now - lastFrameTs) / 1000 : 0.016;
    lastFrameTs = now;
    pulsePhase += Math.min(0.05, dt);

    const keepRunning = stepPhysics(dt);
    render();

    if (keepRunning && !document.hidden) {
      rafId = requestAnimationFrame(frame);
    } else {
      lastFrameTs = 0;
    }
  }

  function wakeLoop(): void {
    if (destroyed || rafId) return;
    lastFrameTs = 0;
    rafId = requestAnimationFrame(frame);
  }

  function hitTest(clientX: number, clientY: number): SimNode | null {
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    let best: SimNode | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < simNodes.length; i++) {
      const sn = simNodes[i];
      const [nx, ny] = worldToScreen(sn.x, sn.y);
      const r = sn.r * Math.pow(zoom, 0.35);
      const hitR = Math.max(20, r + 10);
      const d = Math.hypot(sx - nx, sy - ny);
      // Also allow tapping directly on the label right below the orb
      const inLabel = Math.abs(sx - nx) < Math.max(28, sn.data.term.length * 6.5) && sy >= ny + r - 2 && sy <= ny + r + 24;
      if (d <= hitR || inLabel) {
        const score = d - (sn.id === pinnedId ? 8 : 0);
        if (score < bestScore) {
          bestScore = score;
          best = sn;
        }
      }
    }
    return best;
  }

  // =========================================================================
  // Pointer Interactions: Node Drag + Tap/Pin + Empty-Space Pan + Wheel Zoom
  // =========================================================================
  let pointerMode: 'none' | 'node' | 'pan' = 'none';
  let activePointerId: number | null = null;
  let downX = 0;
  let downY = 0;
  let downPanX = 0;
  let downPanY = 0;
  let movedPx = 0;

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const hit = hitTest(e.clientX, e.clientY);
    downX = e.clientX;
    downY = e.clientY;
    movedPx = 0;

    if (hit) {
      pointerMode = 'node';
      activePointerId = e.pointerId;
      draggedId = hit.id;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {}
      canvas.style.cursor = 'grabbing';
      wakeLoop();
      return;
    }

    // On touch devices at default zoom (1.0), keep vertical page scrolling native unless zoomed in!
    if (e.pointerType === 'touch' && zoom <= 1.04) {
      pointerMode = 'none';
      return;
    }

    pointerMode = 'pan';
    activePointerId = e.pointerId;
    downPanX = panX;
    downPanY = panY;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
    canvas.style.cursor = 'grabbing';
  };

  const onPointerMove = (e: PointerEvent) => {
    if (pointerMode === 'node' && e.pointerId === activePointerId && draggedId !== null) {
      movedPx = Math.max(movedPx, Math.hypot(e.clientX - downX, e.clientY - downY));
      const rect = canvas.getBoundingClientRect();
      const [wx, wy] = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const sn = simNodes[draggedId];
      if (sn) {
        sn.x = Math.max(-1.05, Math.min(1.05, wx));
        sn.y = Math.max(-1.0, Math.min(1.0, wy));
      }
      wakeLoop();
      return;
    }

    if (pointerMode === 'pan' && e.pointerId === activePointerId) {
      const dx = e.clientX - downX;
      const dy = e.clientY - downY;
      movedPx = Math.max(movedPx, Math.hypot(dx, dy));
      const limX = viewW * 0.45 * zoom;
      const limY = viewH * 0.45 * zoom;
      panX = Math.max(-limX, Math.min(limX, downPanX + dx));
      panY = Math.max(-limY, Math.min(limY, downPanY + dy));
      wakeLoop();
      return;
    }

    if (e.pointerType === 'mouse') {
      const hit = hitTest(e.clientX, e.clientY);
      const nextId = hit ? hit.id : null;
      canvas.style.cursor = hit ? 'grab' : zoom > 1.04 ? 'move' : 'default';
      if (nextId !== hoverId) {
        hoverId = nextId;
        notify();
        wakeLoop();
      }
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerId !== activePointerId) {
      // Handle tap on empty space (mobile unpin)
      if (pointerMode === 'none' && e.pointerType === 'touch' && pinnedId !== null) {
        const hit = hitTest(e.clientX, e.clientY);
        if (!hit && Math.hypot(e.clientX - downX, e.clientY - downY) < 8) {
          pinnedId = null;
          notify();
          wakeLoop();
        }
      }
      return;
    }

    const wasClick = movedPx < 6;
    const prevMode = pointerMode;
    const prevDragged = draggedId;

    pointerMode = 'none';
    activePointerId = null;
    draggedId = null;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {}

    if (wasClick) {
      if (prevMode === 'node' && prevDragged !== null) {
        pinnedId = pinnedId === prevDragged ? null : prevDragged;
        notify();
      } else if (prevMode === 'pan' && pinnedId !== null) {
        pinnedId = null;
        notify();
      }
    } else if (prevMode === 'node' && prevDragged !== null) {
      // Pin the node after dragging so the user can inspect its statements right away
      pinnedId = prevDragged;
      notify();
    }

    canvas.style.cursor = 'default';
    wakeLoop();
  };

  const onPointerLeave = () => {
    if (pointerMode === 'none' && hoverId !== null) {
      hoverId = null;
      notify();
      wakeLoop();
    }
  };

  const onWheel = (e: WheelEvent) => {
    // Only intercept wheel when user holds Ctrl/Meta OR is inside fullscreen stage (preserve normal page scroll!)
    const inFullscreen = Boolean(canvas.closest('.vg-section.vg-is-fullscreen'));
    if (!e.ctrlKey && !e.metaKey && !inFullscreen) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    zoom = Math.max(0.7, Math.min(2.35, zoom * factor));
    if (zoom <= 1.01) {
      panX *= 0.6;
      panY *= 0.6;
    }
    wakeLoop();
  };

  // Touch-scroll friendly drag guard: only prevent browser vertical scroll when finger lands on a node orb or canvas is zoomed/non-scrolling fullscreen
  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const inFullscreen = Boolean(canvas.closest('.vg-section.vg-is-fullscreen'));
    const scrollableFs = inFullscreen && (window.innerWidth <= 900 || window.innerHeight <= 540);
    if ((inFullscreen && !scrollableFs) || zoom > 1.04 || hitTest(t.clientX, t.clientY) !== null) {
      e.preventDefault();
    }
  };

  canvas.addEventListener('touchstart', onTouchStart, { passive: false });
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  // Observe stage container directly so fullscreen height/width changes NEVER distort the canvas
  let stageResizeRaf = 0;
  let stageObserver: ResizeObserver | null = null;
  if ('ResizeObserver' in window && canvas.parentElement) {
    stageObserver = new ResizeObserver(() => {
      if (destroyed || stageResizeRaf) return;
      stageResizeRaf = requestAnimationFrame(() => {
        stageResizeRaf = 0;
        if (destroyed) return;
        measureViewport();
        render();
      });
    });
    stageObserver.observe(canvas.parentElement);
  }

  // Initial mount
  measureViewport();
  loadWindowData(true);

  return {
    setWindow(nextWin: '3m' | '6m') {
      if (winKey === nextWin) return;
      winKey = nextWin;
      hoverId = null;
      pinnedId = null;
      draggedId = null;
      loadWindowData(true);
    },
    setFilter(nextFilter: NetworkRoleFilter) {
      filter = nextFilter;
      pinnedId = null;
      notify();
      wakeLoop();
    },
    pinNode(nodeId: number | null) {
      pinnedId = nodeId;
      notify();
      wakeLoop();
    },
    clearSelection() {
      pinnedId = null;
      filter = null;
      notify();
      wakeLoop();
    },
    zoomBy(factor: number) {
      zoom = Math.max(0.7, Math.min(2.35, zoom * factor));
      if (zoom <= 1.02) {
        panX = 0;
        panY = 0;
      }
      wakeLoop();
    },
    resetView() {
      zoom = 1;
      panX = 0;
      panY = 0;
      for (const sn of simNodes) {
        sn.vx = 0;
        sn.vy = 0;
      }
      wakeLoop();
    },
    redraw() {
      measureViewport();
      render();
      wakeLoop();
    },
    destroy() {
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (stageResizeRaf) cancelAnimationFrame(stageResizeRaf);
      stageObserver?.disconnect();
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
}
