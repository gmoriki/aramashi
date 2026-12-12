// @ts-nocheck
export function initAboutFlowDiagram(consoleHref: string, githubHref: string): void {

  const root = document.getElementById('about-flow');
  const stageEl = document.getElementById('afStage');
  const canvas = document.getElementById('afCanvas');
  const captionEl = document.getElementById('afCaption');
  const roModeLabel = document.getElementById('afRoModeLabel');
  const actionLink = document.getElementById('afActionLink');
  const actionText = document.getElementById('afActionText');
  const actionArrow = document.getElementById('afActionArrow');
  const actionExt = document.getElementById('afActionExt');
  const playToggle = document.getElementById('afPlayToggle');
  const playLabel = document.getElementById('afPlayLabel');
  const iconPause = document.getElementById('afIconPause');
  const iconPlay = document.getElementById('afIconPlay');

  if (!root || !stageEl || !canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const PALETTES = {
    light: {
      colors: ['#1e2a23', '#165940', '#9a4706', '#55635a'],
      shades: ['#68786f', '#0d3b29', '#7c3605', '#92a198'],
      softBrand: 'rgba(22, 89, 64, 0.08)',
      softSignal: 'rgba(154, 71, 6, 0.08)',
      boxFill: 'rgba(252, 252, 250, 0.72)',
      glow: 'rgba(154, 71, 6, 0.30)',
    },
    dark: {
      colors: ['#e7eeea', '#5cc498', '#f59e0b', '#9db0a4'],
      shades: ['#8ea398', '#267856', '#b36604', '#6d7f74'],
      softBrand: 'rgba(92, 196, 152, 0.12)',
      softSignal: 'rgba(245, 158, 11, 0.12)',
      boxFill: 'rgba(13, 25, 19, 0.65)',
      glow: 'rgba(245, 158, 11, 0.68)',
    },
  };

  function getPalette() {
    const theme = document.documentElement.getAttribute('data-theme');
    if (theme === 'dark') return PALETTES.dark;
    if (theme === 'light') return PALETTES.light;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? PALETTES.dark : PALETTES.light;
  }

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const easeOutCubic = (t) => {
    const inv = 1 - clamp(t, 0, 1);
    return 1 - inv * inv * inv;
  };
  const easeInOutCubic = (t) => {
    const k = clamp(t, 0, 1);
    return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) * 0.5;
  };

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const line = (x1, y1, x2, y2, opts = {}) => ({ kind: 0, a: x1, b: y1, c: x2, d: y2, ...opts });
  const rect = (x, y, w, h, opts = {}) => ({ kind: 1, a: x, b: y, c: w, d: h, ...opts });
  const box = (x, y, w, h, opts = {}) => ({ kind: 2, a: x, b: y, c: w, d: h, ...opts });

  function drawVoxelBlock(pal, x, y, size, colIdx, alpha, bStyle) {
    if (alpha <= 0.015) return;
    const col = pal.colors[colIdx] || pal.colors[0];
    const shade = pal.shades[colIdx] || pal.shades[0];
    const px = Math.round(x * 2) * 0.5;
    const py = Math.round(y * 2) * 0.5;
    const half = size * 0.5;

    if (bStyle === 2) {
      ctx.globalAlpha = alpha * 0.88;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.0;
      ctx.strokeRect(px - half, py - half, size, size);
      const core = Math.max(1.2, size * 0.28);
      ctx.globalAlpha = alpha * 0.5;
      ctx.fillStyle = col;
      ctx.fillRect(px - core * 0.5, py - core * 0.5, core, core);
      return;
    }

    if (bStyle === 1) {
      const aura = size + 4.0;
      ctx.globalAlpha = alpha * 0.16;
      ctx.fillStyle = col;
      ctx.fillRect(px - aura * 0.5, py - aura * 0.5, aura, aura);
      ctx.globalAlpha = alpha * 0.92;
      ctx.fillStyle = shade;
      ctx.fillRect(px - half, py - half, size, size);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = col;
      ctx.fillRect(px - half, py - half, size, size * 0.72);
      return;
    }

    if (bStyle === 3) {
      ctx.globalAlpha = alpha * 0.84;
      ctx.fillStyle = shade;
      ctx.fillRect(px - half, py - half, size, size);
      ctx.globalAlpha = alpha * 0.96;
      ctx.fillStyle = col;
      ctx.fillRect(px - half, py - half, size, size * 0.62);
      return;
    }

    ctx.globalAlpha = alpha;
    ctx.fillStyle = col;
    ctx.fillRect(px - half, py - half, size, size);
  }

  function drawLabel(pal, x, y, text, colIdx, alpha, align, size, jp, weight) {
    if (alpha <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const w = weight || 600;
    ctx.font = jp
      ? `${w} ${size}px 'Gen Interface JP', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', sans-serif`
      : `${w} ${size}px 'JetBrains Mono', ui-monospace, monospace`;
    ctx.textAlign = align || 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.colors[colIdx] || pal.colors[0];
    ctx.fillText(text, Math.round(x), Math.round(y));
    ctx.restore();
  }

  function drawArrowHead(pal, x, y, dir, colIdx, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = pal.colors[colIdx] || pal.colors[0];
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'square';
    ctx.beginPath();
    if (dir === 'right') {
      ctx.moveTo(x - 6, y - 4); ctx.lineTo(x, y); ctx.lineTo(x - 6, y + 4);
    } else if (dir === 'left') {
      ctx.moveTo(x + 6, y - 4); ctx.lineTo(x, y); ctx.lineTo(x + 6, y + 4);
    } else if (dir === 'up') {
      ctx.moveTo(x - 4, y + 6); ctx.lineTo(x, y); ctx.lineTo(x + 4, y + 6);
    } else if (dir === 'down') {
      ctx.moveTo(x - 4, y - 6); ctx.lineTo(x, y); ctx.lineTo(x + 4, y - 6);
    }
    ctx.stroke();
    ctx.restore();
  }

  function addPersonPictogram(arr, cx, baseY, s, col, accentCol, delay) {
    arr.push(rect(cx - 6.5 * s, baseY - 42 * s, 13 * s, 13 * s, { sw: 1.4, col, op: 0.95, delay }));
    arr.push(box(cx - 3.2 * s, baseY - 37 * s, 2.2 * s, 2.2 * s, { col: accentCol, op: 0.95, delay: delay + 0.04 }));
    arr.push(box(cx + 1.4 * s, baseY - 37 * s, 2.2 * s, 2.2 * s, { col: accentCol, op: 0.95, delay: delay + 0.04 }));
    arr.push(rect(cx - 10.5 * s, baseY - 26 * s, 21 * s, 16 * s, { sw: 1.4, col, op: 0.92, delay: delay + 0.03 }));
    arr.push(box(cx - 2 * s, baseY - 21 * s, 4 * s, 5 * s, { col: accentCol, op: 0.86, delay: delay + 0.06 }));
    arr.push(line(cx - 4.8 * s, baseY - 10 * s, cx - 4.8 * s, baseY, { sw: 1.6, col, op: 0.88, delay: delay + 0.07 }));
    arr.push(line(cx + 4.8 * s, baseY - 10 * s, cx + 4.8 * s, baseY, { sw: 1.6, col, op: 0.88, delay: delay + 0.07 }));
  }

  function addAiBotPictogram(arr, cx, baseY, s, col, eyeCol, delay) {
    arr.push(line(cx, baseY - 50 * s, cx, baseY - 41 * s, { sw: 1.4, col, op: 0.95, delay }));
    arr.push(box(cx - 2.6 * s, baseY - 54 * s, 5.2 * s, 4.2 * s, { col, op: 1.0, beacon: 1, delay: delay + 0.02 }));
    arr.push(rect(cx - 12.5 * s, baseY - 41 * s, 25 * s, 17.5 * s, { sw: 1.5, col, op: 0.96, delay: delay + 0.03 }));
    arr.push(box(cx - 15.5 * s, baseY - 35 * s, 3 * s, 6 * s, { col, op: 0.8, delay: delay + 0.05 }));
    arr.push(box(cx + 12.5 * s, baseY - 35 * s, 3 * s, 6 * s, { col, op: 0.8, delay: delay + 0.05 }));
    arr.push(box(cx - 6.2 * s, baseY - 34 * s, 3.6 * s, 3.6 * s, { col: eyeCol, op: 1.0, delay: delay + 0.06 }));
    arr.push(box(cx + 2.6 * s, baseY - 34 * s, 3.6 * s, 3.6 * s, { col: eyeCol, op: 1.0, delay: delay + 0.06 }));
    arr.push(rect(cx - 9.5 * s, baseY - 21 * s, 19 * s, 14.5 * s, { sw: 1.35, col: 0, op: 0.88, delay: delay + 0.07 }));
    arr.push(line(cx - 5.2 * s, baseY - 15 * s, cx + 5.2 * s, baseY - 15 * s, { sw: 1.3, col: eyeCol, op: 0.9, delay: delay + 0.09 }));
    arr.push(line(cx - 5.2 * s, baseY - 10.5 * s, cx + 2.2 * s, baseY - 10.5 * s, { sw: 1.1, col, op: 0.8, delay: delay + 0.1 }));
    arr.push(line(cx - 7.5 * s, baseY - 2 * s, cx + 7.5 * s, baseY - 2 * s, { sw: 1.5, col: 0, op: 0.82, delay: delay + 0.11 }));
  }

  /* =========================================================================
     DESKTOP LAYOUT (860 x 272) — Wide Architectural Blueprint Stage
     Left: 28..214 (cx 121) | Center: 294..544 (cx 419) | Right: 624..832 (cx 728)
     ========================================================================= */
  function buildDesktopBackbone() {
    const p = [];
    // Left box: Official Public Sources
    p.push(rect(28, 42, 186, 162, { sw: 1.25, col: 0, op: 0.42, delay: 0.02 }));
    // Ministry classical facade
    p.push(line(85, 76, 157, 76, { sw: 1.45, col: 0, op: 0.9, delay: 0.04 }));
    p.push(line(97, 69, 145, 69, { sw: 1.3, col: 0, op: 0.84, delay: 0.05 }));
    p.push(line(109, 63, 133, 63, { sw: 1.2, col: 0, op: 0.76, delay: 0.06 }));
    [94, 112, 130, 148].forEach((x) => {
      p.push(line(x, 76, x, 108, { sw: 1.45, col: 0, op: 0.86, delay: 0.07 }));
    });
    p.push(line(79, 108, 163, 108, { sw: 1.45, col: 0, op: 0.9, delay: 0.08 }));
    // Public document packet
    p.push(rect(91, 122, 60, 32, { sw: 1.25, col: 0, op: 0.8, delay: 0.09 }));
    p.push(line(101, 132, 140, 132, { sw: 1.15, col: 0, op: 0.65, delay: 0.1 }));
    p.push(line(101, 140, 132, 140, { sw: 1.15, col: 1, op: 0.85, delay: 0.11 }));
    p.push(box(135, 142, 7, 5, { col: 2, op: 0.95, beacon: 1, delay: 0.12 }));

    // Wire: Left -> Center
    p.push(line(214, 122, 290, 122, { sw: 1.45, col: 1, op: 0.84, delay: 0.12 }));

    // Center box: Aramashi Hub
    p.push(rect(294, 42, 250, 162, { sw: 1.6, col: 1, op: 0.92, delay: 0.04 }));
    // University Clocktower wireframe (LP motif)
    p.push(line(419, 53, 419, 62, { sw: 1.3, col: 0, op: 0.92, delay: 0.06 }));
    p.push(box(416.5, 49.5, 5, 3.5, { col: 2, op: 0.98, beacon: 1, delay: 0.07 }));
    p.push(rect(407, 62, 24, 34, { sw: 1.3, col: 0, op: 0.92, delay: 0.08 }));
    p.push(rect(413, 68, 12, 12, { sw: 1.3, col: 2, op: 0.98, beacon: 1, delay: 0.09 }));
    p.push(rect(387, 76, 20, 20, { sw: 1.15, col: 0, op: 0.78, delay: 0.1 }));
    p.push(rect(431, 76, 20, 20, { sw: 1.15, col: 0, op: 0.78, delay: 0.1 }));
    p.push(line(372, 96, 466, 96, { sw: 1.05, col: 0, op: 0.45, delay: 0.11 }));

    // Timeline axis inside hub
    p.push(line(318, 118, 520, 118, { sw: 1.35, col: 0, op: 0.48, delay: 0.12 }));
    [340, 380, 420, 460, 496].forEach((tx, idx) => {
      const isLatest = idx === 4;
      const isAccent = idx === 2 || idx === 3;
      p.push(line(tx, isLatest ? 110 : 112, tx, isLatest ? 126 : 124, {
        sw: isLatest ? 2.2 : 1.5,
        col: isLatest ? 2 : isAccent ? 1 : 0,
        op: 0.94,
        beacon: isLatest ? 1 : 0,
        delay: 0.13 + idx * 0.02,
      }));
    });
    return p;
  }

  function buildDesktopHuman() {
    const p = [...buildDesktopBackbone()];
    // Center bottom interface: Clean two-line browser view indicator (mirrors AI 2-port balance)
    p.push(rect(318, 138, 202, 50, { sw: 1.25, col: 1, op: 0.84, delay: 0.2 }));
    p.push(box(329, 150, 5.5, 5.5, { col: 1, op: 0.96, delay: 0.24 }));
    p.push(box(329, 170, 5.5, 5.5, { col: 2, op: 0.94, beacon: 1, delay: 0.27 }));

    // Wire: Center -> Right
    p.push(line(544, 122, 620, 122, { sw: 1.45, col: 1, op: 0.9, delay: 0.22 }));

    // Right box: University Staff & Faculty
    p.push(rect(624, 42, 208, 162, { sw: 1.35, col: 1, op: 0.65, delay: 0.18 }));
    addPersonPictogram(p, 672, 154, 0.92, 0, 1, 0.28);
    addPersonPictogram(p, 728, 156, 1.16, 1, 2, 0.22);
    addPersonPictogram(p, 784, 154, 0.92, 0, 1, 0.32);
    p.push(line(646, 160, 810, 160, { sw: 1.1, col: 0, op: 0.4, delay: 0.34 }));

    // Return path to official primary sources
    p.push(line(728, 204, 728, 236, { sw: 1.35, col: 2, op: 0.86, dashed: 1, delay: 0.4 }));
    p.push(line(121, 236, 728, 236, { sw: 1.35, col: 2, op: 0.86, dashed: 1, delay: 0.42 }));
    p.push(line(121, 236, 121, 208, { sw: 1.35, col: 2, op: 0.86, dashed: 1, delay: 0.44 }));
    return p;
  }

  function buildDesktopAi() {
    const p = [...buildDesktopBackbone()];
    // Center bottom interface: 2 API ports
    p.push(rect(318, 138, 202, 22, { sw: 1.3, col: 2, op: 0.92, beacon: 1, delay: 0.2 }));
    p.push(box(327, 146.5, 5, 5, { col: 2, op: 0.98, beacon: 1, delay: 0.24 }));
    p.push(rect(318, 166, 202, 22, { sw: 1.2, col: 1, op: 0.82, delay: 0.25 }));
    p.push(box(327, 174.5, 5, 5, { col: 1, op: 0.94, delay: 0.28 }));

    // Two-way wires: Query (top) & Response (bottom)
    p.push(line(548, 108, 624, 108, { sw: 1.4, col: 1, op: 0.88, delay: 0.22 }));
    p.push(line(544, 136, 620, 136, { sw: 1.4, col: 2, op: 0.92, delay: 0.24 }));

    // Right box: Local AI x Human (+ local internal document)
    p.push(rect(624, 42, 208, 162, { sw: 1.35, col: 1, op: 0.68, delay: 0.18 }));
    addAiBotPictogram(p, 668, 156, 1.04, 2, 1, 0.24);
    p.push(line(694, 124, 732, 124, { sw: 1.25, col: 0, op: 0.56, dashed: 1, delay: 0.32 }));
    addPersonPictogram(p, 758, 156, 1.04, 0, 1, 0.28);
    // Small local campus policy doc next to person (never leaves local)
    p.push(rect(788, 116, 22, 28, { sw: 1.15, col: 1, op: 0.72, delay: 0.34 }));
    p.push(line(793, 124, 805, 124, { sw: 1.0, col: 0, op: 0.55, delay: 0.36 }));
    p.push(line(793, 130, 803, 130, { sw: 1.0, col: 0, op: 0.45, delay: 0.37 }));
    p.push(line(793, 136, 805, 136, { sw: 1.0, col: 1, op: 0.7, delay: 0.38 }));
    p.push(line(640, 160, 816, 160, { sw: 1.1, col: 0, op: 0.4, delay: 0.36 }));

    // Primary URL provenance line from Sources -> Human
    p.push(line(121, 204, 121, 236, { sw: 1.3, col: 1, op: 0.8, dashed: 1, delay: 0.4 }));
    p.push(line(121, 236, 758, 236, { sw: 1.3, col: 1, op: 0.8, dashed: 1, delay: 0.42 }));
    p.push(line(758, 236, 758, 208, { sw: 1.3, col: 1, op: 0.8, dashed: 1, delay: 0.44 }));
    return p;
  }

  /* =========================================================================
     MOBILE LAYOUT (360 x 436) — Crisp Vertical 3-Tier Flow (Zero Horizontal Scroll)
     Boxes: x = 58..338 (w 280, cx 198), Return rail on left x = 28
     ========================================================================= */
  function buildMobileBackbone() {
    const p = [];
    // Top box: Official Public Sources
    p.push(rect(58, 22, 280, 82, { sw: 1.25, col: 0, op: 0.45, delay: 0.02 }));
    p.push(line(82, 50, 124, 50, { sw: 1.35, col: 0, op: 0.9, delay: 0.04 }));
    p.push(line(90, 44, 116, 44, { sw: 1.2, col: 0, op: 0.82, delay: 0.05 }));
    [87, 98, 109, 119].forEach((x) => {
      p.push(line(x, 50, x, 74, { sw: 1.3, col: 0, op: 0.84, delay: 0.06 }));
    });
    p.push(line(78, 74, 128, 74, { sw: 1.35, col: 0, op: 0.9, delay: 0.07 }));
    p.push(box(122, 79, 6, 4, { col: 2, op: 0.95, beacon: 1, delay: 0.09 }));

    // Wire: Top -> Middle
    p.push(line(198, 104, 198, 134, { sw: 1.4, col: 1, op: 0.86, delay: 0.1 }));

    // Middle box: Aramashi
    p.push(rect(58, 136, 280, 110, { sw: 1.55, col: 1, op: 0.92, delay: 0.04 }));
    // Mini clocktower left
    p.push(line(102, 146, 102, 152, { sw: 1.2, col: 0, op: 0.9, delay: 0.06 }));
    p.push(box(100, 143, 4, 3, { col: 2, op: 0.96, beacon: 1, delay: 0.07 }));
    p.push(rect(93, 152, 18, 26, { sw: 1.2, col: 0, op: 0.9, delay: 0.08 }));
    p.push(rect(98, 157, 8, 8, { sw: 1.2, col: 2, op: 0.96, beacon: 1, delay: 0.09 }));
    p.push(rect(79, 162, 14, 16, { sw: 1.05, col: 0, op: 0.72, delay: 0.1 }));
    p.push(rect(111, 162, 14, 16, { sw: 1.05, col: 0, op: 0.72, delay: 0.1 }));
    // Timeline axis right of clocktower
    p.push(line(144, 170, 320, 170, { sw: 1.3, col: 0, op: 0.48, delay: 0.12 }));
    [164, 200, 236, 272, 304].forEach((tx, idx) => {
      const isLatest = idx === 4;
      p.push(line(tx, isLatest ? 163 : 165, tx, isLatest ? 177 : 175, {
        sw: isLatest ? 2.1 : 1.4,
        col: isLatest ? 2 : idx >= 2 ? 1 : 0,
        op: 0.92,
        beacon: isLatest ? 1 : 0,
        delay: 0.13 + idx * 0.02,
      }));
    });
    return p;
  }

  function buildMobileHuman() {
    const p = [...buildMobileBackbone()];
    p.push(rect(74, 198, 248, 34, { sw: 1.2, col: 1, op: 0.8, delay: 0.2 }));
    p.push(box(84, 212, 5, 5, { col: 1, op: 0.95, delay: 0.24 }));
    p.push(line(198, 246, 198, 278, { sw: 1.4, col: 1, op: 0.9, delay: 0.22 }));
    p.push(rect(58, 280, 280, 108, { sw: 1.3, col: 1, op: 0.65, delay: 0.18 }));
    addPersonPictogram(p, 148, 354, 0.86, 0, 1, 0.26);
    addPersonPictogram(p, 198, 356, 1.04, 1, 2, 0.22);
    addPersonPictogram(p, 248, 354, 0.86, 0, 1, 0.3);
    p.push(line(114, 359, 282, 359, { sw: 1.05, col: 0, op: 0.4, delay: 0.34 }));

    // Left vertical return rail
    p.push(line(58, 334, 26, 334, { sw: 1.3, col: 2, op: 0.86, dashed: 1, delay: 0.38 }));
    p.push(line(26, 334, 26, 63, { sw: 1.3, col: 2, op: 0.86, dashed: 1, delay: 0.4 }));
    p.push(line(26, 63, 54, 63, { sw: 1.3, col: 2, op: 0.86, dashed: 1, delay: 0.42 }));
    return p;
  }

  function buildMobileAi() {
    const p = [...buildMobileBackbone()];
    p.push(rect(74, 194, 248, 20, { sw: 1.25, col: 2, op: 0.92, beacon: 1, delay: 0.2 }));
    p.push(box(83, 201.5, 4.5, 4.5, { col: 2, op: 0.98, beacon: 1, delay: 0.24 }));
    p.push(rect(74, 218, 248, 19, { sw: 1.15, col: 1, op: 0.8, delay: 0.25 }));
    p.push(box(83, 225, 4.5, 4.5, { col: 1, op: 0.92, delay: 0.28 }));

    p.push(line(174, 250, 174, 280, { sw: 1.35, col: 1, op: 0.88, delay: 0.22 }));
    p.push(line(222, 246, 222, 276, { sw: 1.35, col: 2, op: 0.92, delay: 0.24 }));

    p.push(rect(58, 280, 280, 108, { sw: 1.3, col: 1, op: 0.68, delay: 0.18 }));
    addAiBotPictogram(p, 126, 356, 0.92, 2, 1, 0.24);
    p.push(line(156, 326, 202, 326, { sw: 1.2, col: 0, op: 0.56, dashed: 1, delay: 0.32 }));
    addPersonPictogram(p, 232, 356, 0.92, 0, 1, 0.28);
    p.push(rect(264, 320, 22, 28, { sw: 1.1, col: 1, op: 0.72, delay: 0.34 }));
    p.push(line(269, 328, 281, 328, { sw: 0.95, col: 0, op: 0.55, delay: 0.35 }));
    p.push(line(269, 334, 279, 334, { sw: 0.95, col: 0, op: 0.45, delay: 0.36 }));
    p.push(line(269, 340, 281, 340, { sw: 0.95, col: 1, op: 0.7, delay: 0.37 }));
    p.push(line(90, 359, 304, 359, { sw: 1.05, col: 0, op: 0.4, delay: 0.36 }));

    // Left vertical provenance rail
    p.push(line(58, 63, 26, 63, { sw: 1.25, col: 1, op: 0.82, dashed: 1, delay: 0.38 }));
    p.push(line(26, 63, 26, 334, { sw: 1.25, col: 1, op: 0.82, dashed: 1, delay: 0.4 }));
    p.push(line(26, 334, 54, 334, { sw: 1.25, col: 1, op: 0.82, dashed: 1, delay: 0.42 }));
    return p;
  }

  const MODE_META = {
    human: {
      badge: '人が使う',
      caption: '国の会議資料を年表と要点でつかみ、教務・IR・経営など担当の目で公式PDFの原本へ戻ります。',
      linkHref: consoleHref,
      linkText: '年表をひらく',
      external: false,
    },
    ai: {
      badge: 'AI が使う',
      caption: 'Copilot・Gemini・Claude など職場の AI から直接照会し、学内資料をあらまし側へアップロードせず公式URL付きの根拠を返します。',
      linkHref: githubHref,
      linkText: 'GitHub で仕様を見る',
      external: true,
    },
  };

  function renderDesktopOverlay(mode, pal, actT, simTime) {
    const aIn = smoothstep(0.0, 0.22, actT);
    drawLabel(pal, 121, 24, '国の公開資料', 0, 0.92 * aIn, 'center', 12.5, true, 700);
    drawLabel(pal, 419, 24, 'あ ら ま し', 1, 0.98 * aIn, 'center', 13, true, 700);
    drawLabel(pal, 121, 184, '文科省・内閣・国会・WARP', 3, 0.88 * aIn, 'center', 10.5, true, 500);
    drawLabel(pal, 254, 106, '日次巡回', 3, 0.84 * aIn, 'center', 10.5, true, 500);
    drawArrowHead(pal, 292, 122, 'right', 1, 0.92 * aIn);

    const tIn = (simTime * 0.5) % 1;
    drawVoxelBlock(pal, lerp(218, 286, tIn), 122, 4.8, 1, 0.96 * aIn, 1);

    const pulse = 0.7 + 0.3 * Math.sin(simTime * 4.0);
    drawVoxelBlock(pal, 496, 107, 5.2, 2, pulse * aIn, 1);

    if (mode === 'human') {
      drawLabel(pal, 728, 24, '大学関係者', 1, 0.98 * aIn, 'center', 12.5, true, 700);
      drawLabel(pal, 344, 153, '年表・フィード・図解', 0, 0.94 * aIn, 'left', 10.5, true, 600);
      drawLabel(pal, 344, 173, '直近要点・前回変化・部署別', 3, 0.88 * aIn, 'left', 9.8, true, 500);
      drawLabel(pal, 584, 106, 'ブラウザ', 1, 0.9 * aIn, 'center', 10.5, true, 600);
      drawLabel(pal, 728, 184, '教務・IR・企画・経営・教員', 3, 0.9 * aIn, 'center', 10.5, true, 500);
      drawLabel(pal, 424, 254, '学内判断や引用の際は公式PDFの原本へ戻る', 2, 0.94 * aIn, 'center', 11.5, true, 600);

      drawArrowHead(pal, 622, 122, 'right', 1, 0.94 * aIn);
      drawArrowHead(pal, 121, 206, 'up', 2, 0.94 * aIn);

      const tOut = (simTime * 0.5 + 0.38) % 1;
      drawVoxelBlock(pal, lerp(548, 616, tOut), 122, 5.0, 1, 0.96 * aIn, 1);
      const tRet = (simTime * 0.25) % 1;
      drawVoxelBlock(pal, lerp(722, 128, tRet), 236, 4.6, 2, 0.92 * aIn, 3);
      const bob = Math.sin(simTime * 2.8) * 1.8;
      drawVoxelBlock(pal, 728, 96 + bob, 4.6, 2, (0.55 + 0.45 * Math.sin(simTime * 2.8)) * aIn, 1);
    } else {
      drawLabel(pal, 728, 24, '手元の AI × 大学関係者', 1, 0.98 * aIn, 'center', 12.5, true, 700);
      drawLabel(pal, 424, 149, '/mcp（7ツール・読取専用）', 2, 0.96 * aIn, 'center', 10.5, false, 600);
      drawLabel(pal, 424, 177, '/llms.txt · /api/v1 · .md', 1, 0.92 * aIn, 'center', 10.5, false, 600);
      drawLabel(pal, 584, 94, '照会', 1, 0.9 * aIn, 'center', 10.5, true, 600);
      drawLabel(pal, 584, 151, '応答', 2, 0.94 * aIn, 'center', 10.5, true, 600);
      drawLabel(pal, 668, 184, 'AI エージェント', 2, 0.94 * aIn, 'center', 10.2, true, 600);
      drawLabel(pal, 774, 184, '人・学内資料', 0, 0.9 * aIn, 'center', 10.2, true, 500);
      drawLabel(pal, 444, 254, 'すべての応答に公式一次URLを同梱（公式サーバーへ追加負荷なし）', 1, 0.94 * aIn, 'center', 11.2, true, 600);

      drawArrowHead(pal, 546, 108, 'left', 1, 0.94 * aIn);
      drawArrowHead(pal, 622, 136, 'right', 2, 0.96 * aIn);
      drawArrowHead(pal, 758, 206, 'up', 1, 0.92 * aIn);

      const cyc = (simTime * 0.34) % 1;
      if (cyc < 0.24) {
        const u = easeInOutCubic(cyc / 0.24);
        drawVoxelBlock(pal, lerp(732, 694, u), 124, 4.6, 1, 0.95 * aIn, 1);
      } else if (cyc < 0.54) {
        const u = easeInOutCubic((cyc - 0.24) / 0.3);
        drawVoxelBlock(pal, lerp(618, 550, u), 108, 4.8, 1, 0.96 * aIn, 1);
      } else if (cyc < 0.82) {
        const u = easeInOutCubic((cyc - 0.54) / 0.28);
        drawVoxelBlock(pal, lerp(550, 618, u), 136, 5.2, 2, 0.98 * aIn, 1);
      } else {
        const u = easeInOutCubic((cyc - 0.82) / 0.18);
        drawVoxelBlock(pal, lerp(694, 732, u), 124, 5.0, 2, 0.98 * aIn, 1);
      }

      const botPulse = 0.65 + 0.35 * Math.sin(simTime * 4.8);
      drawVoxelBlock(pal, 668, 102, 4.8, 2, botPulse * aIn, 1);
      const tCit = (simTime * 0.24) % 1;
      drawVoxelBlock(pal, lerp(128, 752, tCit), 236, 4.4, 1, 0.88 * aIn, 3);
    }
  }

  function renderMobileOverlay(mode, pal, actT, simTime) {
    const aIn = smoothstep(0.0, 0.22, actT);
    drawLabel(pal, 146, 48, '国の公開資料', 0, 0.94 * aIn, 'left', 13, true, 700);
    drawLabel(pal, 146, 68, '文科省・内閣・国会・WARP', 3, 0.88 * aIn, 'left', 10.5, true, 500);
    drawLabel(pal, 210, 120, '日次巡回', 3, 0.85 * aIn, 'left', 10.5, true, 500);
    drawLabel(pal, 144, 152, 'あ ら ま し', 1, 0.98 * aIn, 'left', 12.5, true, 700);
    drawArrowHead(pal, 198, 136, 'down', 1, 0.92 * aIn);

    const tIn = (simTime * 0.52) % 1;
    drawVoxelBlock(pal, 198, lerp(108, 132, tIn), 4.4, 1, 0.95 * aIn, 1);
    const pulse = 0.7 + 0.3 * Math.sin(simTime * 4.0);
    drawVoxelBlock(pal, 304, 160, 4.6, 2, pulse * aIn, 1);

    if (mode === 'human') {
      drawLabel(pal, 100, 215, '年表・フィード・図解・直近要点', 0, 0.86 * aIn, 'left', 10.5, true, 500);
      drawLabel(pal, 210, 263, 'ブラウザ', 1, 0.9 * aIn, 'left', 10.5, true, 600);
      drawLabel(pal, 198, 297, '大学関係者', 1, 0.98 * aIn, 'center', 12.5, true, 700);
      drawLabel(pal, 198, 374, '教務・IR・企画・経営・教員', 3, 0.88 * aIn, 'center', 10.5, true, 500);
      drawLabel(pal, 180, 412, '判断や引用の際は公式PDFの原本へ戻る', 2, 0.94 * aIn, 'center', 11, true, 600);

      drawArrowHead(pal, 198, 280, 'down', 1, 0.92 * aIn);
      drawArrowHead(pal, 56, 63, 'right', 2, 0.92 * aIn);

      const tOut = (simTime * 0.52 + 0.4) % 1;
      drawVoxelBlock(pal, 198, lerp(250, 274, tOut), 4.4, 1, 0.95 * aIn, 1);
      const tRet = (simTime * 0.28) % 1;
      drawVoxelBlock(pal, 26, lerp(328, 70, tRet), 4.2, 2, 0.9 * aIn, 3);
    } else {
      drawLabel(pal, 100, 204, '/mcp（7ツール・読取専用）', 2, 0.96 * aIn, 'left', 10.5, false, 600);
      drawLabel(pal, 100, 227, '/llms.txt · /api/v1 · .md', 1, 0.92 * aIn, 'left', 10.5, false, 600);
      drawLabel(pal, 152, 263, '照会', 1, 0.9 * aIn, 'right', 10.5, true, 600);
      drawLabel(pal, 244, 263, '応答', 2, 0.94 * aIn, 'left', 10.5, true, 600);
      drawLabel(pal, 198, 297, '手元の AI × 大学関係者', 1, 0.98 * aIn, 'center', 12.5, true, 700);
      drawLabel(pal, 126, 374, 'AI エージェント', 2, 0.94 * aIn, 'center', 10.2, true, 600);
      drawLabel(pal, 250, 374, '人・学内資料', 0, 0.9 * aIn, 'center', 10.2, true, 500);
      drawLabel(pal, 180, 412, '公式一次URLを同梱・公式へ追加負荷なし', 1, 0.94 * aIn, 'center', 10.8, true, 600);

      drawArrowHead(pal, 174, 248, 'up', 1, 0.92 * aIn);
      drawArrowHead(pal, 222, 278, 'down', 2, 0.94 * aIn);
      drawArrowHead(pal, 56, 334, 'right', 1, 0.92 * aIn);

      const tQ = (simTime * 0.45) % 1;
      drawVoxelBlock(pal, 174, lerp(276, 252, tQ), 4.2, 1, 0.94 * aIn, 1);
      const tA = (simTime * 0.45 + 0.5) % 1;
      drawVoxelBlock(pal, 222, lerp(250, 274, tA), 4.6, 2, 0.96 * aIn, 1);
      const tCit = (simTime * 0.28) % 1;
      drawVoxelBlock(pal, 26, lerp(70, 328, tCit), 4.0, 1, 0.88 * aIn, 3);
    }
  }

  function normalizePrimitives(list) {
    return list.map((p) => {
      if (p.kind === 0) {
        return {
          kind: 0, x1: p.a, y1: p.b, x2: p.c, y2: p.d,
          tx: (p.a + p.c) * 0.5, ty: (p.b + p.d) * 0.5,
          len: Math.hypot(p.c - p.a, p.d - p.b),
          angle: Math.atan2(p.d - p.b, p.c - p.a),
          sw: p.sw ?? 1.25, col: p.col ?? 0, op: p.op ?? 0.9,
          dashed: p.dashed ?? 0, beacon: p.beacon ?? 0, delay: p.delay ?? 0,
        };
      }
      return {
        kind: p.kind, rx: p.a, ry: p.b, rw: p.c, rh: p.d,
        tx: p.a + p.c * 0.5, ty: p.b + p.d * 0.5,
        len: Math.hypot(p.c, p.d), angle: 0,
        sw: p.sw ?? 1.25, col: p.col ?? 0, op: p.op ?? 0.9,
        dashed: 0, beacon: p.beacon ?? 0, delay: p.delay ?? 0,
      };
    });
  }

  const compiledDesktop = {
    human: normalizePrimitives(buildDesktopHuman()),
    ai: normalizePrimitives(buildDesktopAi()),
  };
  const compiledMobile = {
    human: normalizePrimitives(buildMobileHuman()),
    ai: normalizePrimitives(buildMobileAi()),
  };

  const MORPH_DURATION = 0.82;
  const POOL_SIZE = 140;
  const rand = mulberry32(20261208);
  const slots = [];
  for (let i = 0; i < POOL_SIZE; i++) {
    slots.push({
      rx: rand(),
      ry: rand(),
      colIdx: rand() < 0.5 ? 0 : rand() < 0.85 ? 1 : 2,
      bStyle: rand() < 0.2 ? 2 : rand() < 0.5 ? 3 : 0,
      size: 1.8 + rand() * 1.6,
      rot0: (rand() - 0.5) * 1.1,
      swirlSign: rand() < 0.5 ? 1 : -1,
      swirlAmp: 14 + rand() * 20,
      stagger: (i / POOL_SIZE) * 0.3,
      twPhase: rand() * Math.PI * 2,
    });
  }

  const mobileMq = window.matchMedia('(max-width: 767px)');
  const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
  let isMobileLayout = mobileMq.matches;
  let reducedMotion = reducedMq.matches;
  let playing = !reducedMotion;
  let isVisible = true;
  const initialMode =
    root.getAttribute('data-mode') === 'ai' ||
    document.getElementById('tab-ai')?.getAttribute('aria-selected') === 'true'
      ? 'ai'
      : 'human';
  let currentMode = initialMode;
  let prevMode = initialMode;
  let modeElapsed = MORPH_DURATION + 1.0;
  let simTime = 1.2;
  let rafId = 0;
  let lastTs = 0;
  let curBufW = 0;
  let curBufH = 0;

  function getLogicalDims() {
    return isMobileLayout ? { w: 360, h: 436 } : { w: 860, h: 272 };
  }

  function syncBackingStore() {
    const rect = canvas.getBoundingClientRect();
    const { w: lw, h: lh } = getLogicalDims();
    const cssW = rect.width || lw;
    const cssH = rect.height || lh;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const bufW = Math.max(1, Math.round(cssW * dpr));
    const bufH = Math.max(1, Math.round(cssH * dpr));
    if (bufW === curBufW && bufH === curBufH) return;
    curBufW = bufW;
    curBufH = bufH;
    canvas.width = bufW;
    canvas.height = bufH;
    ctx.setTransform(bufW / lw, 0, 0, bufH / lh, 0, 0);
  }

  function syncChrome() {
    const cfg = MODE_META[currentMode];
    root.setAttribute('data-mode', currentMode);
    if (roModeLabel) roModeLabel.textContent = cfg.badge;
    if (captionEl) captionEl.textContent = cfg.caption;
    if (actionLink) {
      actionLink.setAttribute('href', cfg.linkHref);
      if (cfg.external) {
        actionLink.setAttribute('target', '_blank');
        actionLink.setAttribute('rel', 'noopener noreferrer');
      } else {
        actionLink.removeAttribute('target');
        actionLink.removeAttribute('rel');
      }
    }
    if (actionText) actionText.textContent = cfg.linkText;
    if (actionArrow) actionArrow.style.display = cfg.external ? 'none' : '';
    if (actionExt) actionExt.style.display = cfg.external ? '' : 'none';
    if (playToggle) playToggle.setAttribute('aria-pressed', String(!playing));
    if (playLabel) playLabel.textContent = playing ? '一時停止' : '再生';
    if (iconPause) iconPause.style.display = playing ? '' : 'none';
    if (iconPlay) iconPlay.style.display = playing ? 'none' : '';
  }

  function setMode(nextMode, emitToPage) {
    const safe = nextMode === 'ai' ? 'ai' : 'human';
    if (safe !== currentMode) {
      prevMode = currentMode;
      currentMode = safe;
      modeElapsed = reducedMotion || !playing ? MORPH_DURATION + 1.0 : 0;
    }
    syncChrome();
    renderFrame();
    if (playing && isVisible) startLoop();
    if (emitToPage) {
      window.dispatchEvent(
        new CustomEvent('aramashi-flow-scenario-change', {
          detail: { scenario: safe === 'ai' ? 'ai' : 'overview' },
        })
      );
    }
  }

  function drawPrimitive(pal, it, x, y, formT, rot0) {
    if (formT <= 0.01) return;
    const col = pal.colors[it.col] || pal.colors[0];
    ctx.save();
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.globalAlpha = it.op * formT;
    if (it.beacon && formT > 0.5) {
      ctx.shadowColor = pal.glow;
      ctx.shadowBlur = 5 * smoothstep(0.5, 1, formT);
    }
    if (it.kind === 0) {
      const halfLen = it.len * 0.5 * (0.12 + 0.88 * easeOutCubic(formT));
      const ang = it.angle + rot0 * (1 - formT) * (1 - formT);
      const dx = Math.cos(ang) * halfLen;
      const dy = Math.sin(ang) * halfLen;
      ctx.strokeStyle = col;
      ctx.lineWidth = it.sw;
      ctx.setLineDash(it.dashed ? [3.5, 4] : []);
      ctx.beginPath();
      ctx.moveTo(x - dx, y - dy);
      ctx.lineTo(x + dx, y + dy);
      ctx.stroke();
    } else if (it.kind === 1) {
      const sc = 0.25 + 0.75 * easeOutCubic(formT);
      const w = it.rw * sc;
      const h = it.rh * sc;
      ctx.strokeStyle = col;
      ctx.lineWidth = it.sw;
      ctx.setLineDash([]);
      ctx.strokeRect(x - w * 0.5, y - h * 0.5, w, h);
    } else {
      const sc = 0.4 + 0.6 * easeOutCubic(formT);
      const w = it.rw * sc;
      const h = it.rh * sc;
      ctx.fillStyle = col;
      ctx.fillRect(x - w * 0.5, y - h * 0.5, w, h);
    }
    ctx.restore();
  }

  function renderFrame() {
    syncBackingStore();
    const { w: lw, h: lh } = getLogicalDims();
    const pal = getPalette();
    ctx.clearRect(0, 0, lw, lh);

    // Subtle paper fill behind the 3 architectural boxes for figure-ground clarity
    ctx.save();
    ctx.fillStyle = pal.boxFill;
    if (!isMobileLayout) {
      ctx.fillRect(28, 42, 186, 162);
      ctx.fillRect(294, 42, 250, 162);
      ctx.fillRect(624, 42, 208, 162);
    } else {
      ctx.fillRect(58, 22, 280, 82);
      ctx.fillRect(58, 136, 280, 110);
      ctx.fillRect(58, 280, 280, 108);
    }
    ctx.restore();

    const set = isMobileLayout ? compiledMobile : compiledDesktop;
    const fromItems = set[prevMode];
    const toItems = set[currentMode];
    const morphRaw = reducedMotion ? 1 : clamp(modeElapsed / MORPH_DURATION, 0, 1);

    for (let i = 0; i < POOL_SIZE; i++) {
      const s = slots[i];
      const dxBase = (0.14 + s.rx * 0.74) * lw;
      const dyBase = (0.14 + s.ry * 0.72) * lh;
      const fIt = i < fromItems.length ? fromItems[i] : null;
      const tIt = i < toItems.length ? toItems[i] : null;

      if (!fIt && !tIt) {
        const ax = dxBase + Math.sin(simTime * 0.36 + s.twPhase) * 5;
        const ay = dyBase + Math.cos(simTime * 0.32 + s.twPhase) * 4;
        drawVoxelBlock(pal, ax, ay, s.size, s.colIdx, 0.11, s.bStyle);
        continue;
      }

      const fx = fIt ? fIt.tx : dxBase;
      const fy = fIt ? fIt.ty : dyBase;
      const tx = tIt ? tIt.tx : dxBase;
      const ty = tIt ? tIt.ty : dyBase;

      const isShared = fIt && tIt && Math.hypot(tx - fx, ty - fy) < 0.5 && fIt.kind === tIt.kind;
      if (isShared) {
        drawPrimitive(pal, tIt, tx, ty, 1, 0);
        continue;
      }

      const stagger = tIt ? tIt.delay * 0.3 : s.stagger;
      const localU = easeInOutCubic(clamp((morphRaw - stagger) / (1 - stagger), 0, 1));
      const inv = 1 - localU;

      const dx = tx - fx;
      const dy = ty - fy;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = (-dy / dist) * s.swirlSign;
      const ny = (dx / dist) * s.swirlSign;
      const bend = s.swirlAmp * inv * localU * 2.0;
      const ctrlX = (fx + tx) * 0.5 + nx * bend;
      const ctrlY = (fy + ty) * 0.5 + ny * bend;

      const x = inv * inv * fx + 2 * inv * localU * ctrlX + localU * localU * tx;
      const y = inv * inv * fy + 2 * inv * localU * ctrlY + localU * localU * ty;

      if (fIt && prevMode !== currentMode && localU < 0.42) {
        drawPrimitive(pal, fIt, x, y, 1 - smoothstep(0.0, 0.36, localU), s.rot0);
      }

      const midPeak = Math.sin(localU * Math.PI);
      const voxelAlpha = tIt
        ? clamp(midPeak * 0.9, 0, 0.94) * (1 - smoothstep(0.6, 0.95, localU))
        : lerp(0.7, 0.11, localU);

      if (voxelAlpha > 0.02) {
        const colIdx = tIt ? tIt.col : s.colIdx;
        const bStyle = tIt && tIt.beacon ? 1 : tIt && tIt.kind === 1 ? 2 : s.bStyle;
        drawVoxelBlock(pal, x, y, s.size * 1.2, colIdx, voxelAlpha, bStyle);
      }

      if (tIt) {
        const formT = prevMode === currentMode ? 1 : smoothstep(0.28, 0.96, localU);
        drawPrimitive(pal, tIt, x, y, formT, s.rot0);
      }
    }

    const actT = reducedMotion ? 1 : clamp((modeElapsed - MORPH_DURATION * 0.55) / 0.85, 0, 1);
    if (actT > 0.01) {
      ctx.save();
      if (isMobileLayout) {
        renderMobileOverlay(currentMode, pal, actT, simTime);
      } else {
        renderDesktopOverlay(currentMode, pal, actT, simTime);
      }
      ctx.restore();
    }
  }

  function tick(ts) {
    rafId = 0;
    if (document.hidden || !isVisible || !playing) return;
    const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 1 / 60;
    lastTs = ts;
    simTime += dt;
    modeElapsed += dt;
    renderFrame();
    if (playing && isVisible && !document.hidden) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function startLoop() {
    if (document.hidden || !isVisible || !playing) return;
    if (!rafId) {
      lastTs = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
  }

  stageEl.addEventListener('click', () => {
    setMode(currentMode === 'human' ? 'ai' : 'human', true);
  });
  stageEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setMode(currentMode === 'human' ? 'ai' : 'human', true);
    }
  });

  if (playToggle) {
    playToggle.addEventListener('click', () => {
      playing = !playing;
      if (playing) reducedMotion = false;
      syncChrome();
      if (playing) startLoop();
      else {
        stopLoop();
        renderFrame();
      }
    });
  }

  window.addEventListener('aramashi-about-mode-change', (e) => {
    const mode = e && e.detail && e.detail.mode;
    if (mode === 'ai' || mode === 'human') {
      setMode(mode, false);
    }
  });

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      isVisible = Boolean(entries[0] && entries[0].isIntersecting);
      if (isVisible) {
        renderFrame();
        if (playing) startLoop();
      } else {
        stopLoop();
      }
    }, { threshold: 0.02 });
    io.observe(stageEl);
  }

  if ('MutationObserver' in window) {
    new MutationObserver(() => {
      renderFrame();
    }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else if (playing && isVisible) startLoop();
  });

  function handleResize() {
    const nextMob = mobileMq.matches;
    if (nextMob !== isMobileLayout) {
      isMobileLayout = nextMob;
      modeElapsed = MORPH_DURATION + 1.0;
    }
    curBufW = 0;
    curBufH = 0;
    renderFrame();
  }

  window.addEventListener('resize', handleResize, { passive: true });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      curBufW = 0;
      curBufH = 0;
      renderFrame();
    });
  }

  syncChrome();
  renderFrame();
  if (playing) startLoop();

}
