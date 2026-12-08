// @ts-nocheck
import '../styles/introModal.css';

export interface IntroModalParams {
  councilCount: number;
  meetingCount: string;
  pendingCount: string;
  themeCount: number;
}

let controller: { openModal: () => void } | null = null;

export function mountIntroModal(params: IntroModalParams): { openModal: () => void } {
  if (controller) return controller;
  const { councilCount, meetingCount, pendingCount, themeCount } = params;
  const init = () => {

    const PREF_KEY = 'aramashi:prefs:v1';
    const backdrop = document.getElementById('intro-modal-backdrop');
    const dialogEl = document.getElementById('intro-dialog');
    const stageEl = document.getElementById('intro-stage');
    const canvas = document.getElementById('intro-vbm-canvas');
    const closeX = document.getElementById('intro-close-x');
    const enterBtn = document.getElementById('intro-enter-btn');
    const dontShowInput = document.getElementById('intro-dont-show');
    const capStepEl = document.getElementById('intro-cap-step');
    const capTitleEl = document.getElementById('intro-cap-title');
    const capSubEl = document.getElementById('intro-cap-sub');
    if (!backdrop || !dialogEl || !stageEl || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const chapBtns = Array.from(backdrop.querySelectorAll('[data-intro-scene]'));
    const chapFills = Array.from(backdrop.querySelectorAll('[data-intro-fill]'));

    // Adaptive Light Paper / Dark Pine Sumi 4-color architectural palette
    const PALETTE_LIGHT = {
      colors: ['#1e2a23', '#165940', '#b45309', '#5f6d63'],
      shades: ['#74857a', '#0d3b29', '#7c2d12', '#95a399'],
      cursorOutline: '#fcfcfa',
      panelBg: 'rgba(252, 252, 250, 0.94)',
      softBrand: 'rgba(22, 89, 64, 0.14)',
      softSignal: 'rgba(180, 83, 9, 0.14)',
      glow: 'rgba(180, 83, 9, 0.36)',
    };
    const PALETTE_DARK = {
      colors: ['#e7eeea', '#5cc498', '#f59e0b', '#f5ecdb'],
      shades: ['#8ea398', '#267856', '#b36604', '#bfb198'],
      cursorOutline: '#091510',
      panelBg: 'rgba(9, 21, 16, 0.94)',
      softBrand: 'rgba(92, 196, 152, 0.18)',
      softSignal: 'rgba(245, 158, 11, 0.18)',
      glow: 'rgba(245, 158, 11, 0.68)',
    };

    function getPalette() {
      return document.documentElement.getAttribute('data-theme') === 'dark' ? PALETTE_DARK : PALETTE_LIGHT;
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
      return () => {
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

    // SCENE 01: Minimalist University Clocktower + Avenue + Timeline Horizon (LP signature blueprint)
    function buildScene1Primitives() {
      const p = [];
      // Horizon + Timeline meridian below campus
      p.push(line(64, 174, 496, 174, { sw: 1.1, col: 0, op: 0.4, delay: 0.08 }));
      p.push(line(96, 214, 464, 214, { sw: 1.4, col: 1, op: 0.65, delay: 0.2 }));
      [130, 186, 242, 298, 354, 412].forEach((tx, i) => {
        const isAmber = i >= 4;
        p.push(line(tx, 207, tx, 221, { sw: isAmber ? 2.1 : 1.5, col: isAmber ? 2 : 1, op: 0.92, beacon: isAmber ? 1 : 0, delay: 0.32 + i * 0.04 }));
      });

      // University Clocktower wireframe (line-only simplicity)
      p.push(line(280, 34, 280, 48, { sw: 1.4, col: 0, op: 0.9, delay: 0.14 }));
      p.push(box(277, 29, 6, 4, { col: 2, op: 0.96, beacon: 1, delay: 0.2 }));
      p.push(rect(264, 48, 32, 12, { sw: 1.35, col: 0, op: 0.9, delay: 0.18 }));
      p.push(rect(256, 60, 48, 114, { sw: 1.45, col: 0, op: 0.92, delay: 0.22 }));
      // Clockface
      p.push(rect(270, 72, 20, 20, { sw: 1.4, col: 2, op: 0.96, beacon: 1, delay: 0.3 }));
      p.push(line(280, 82, 280, 76, { sw: 1.4, col: 2, op: 0.98, delay: 0.34 }));
      p.push(line(280, 82, 285, 82, { sw: 1.4, col: 2, op: 0.98, delay: 0.36 }));
      // Entrance arch
      p.push(rect(270, 148, 20, 26, { sw: 1.2, col: 1, op: 0.85, delay: 0.34 }));

      // Left & right campus wings
      p.push(rect(194, 126, 62, 48, { sw: 1.3, col: 0, op: 0.82, delay: 0.26 }));
      p.push(rect(304, 126, 62, 48, { sw: 1.3, col: 0, op: 0.82, delay: 0.26 }));
      [206, 222, 238, 316, 332, 348].forEach((wx, i) => {
        p.push(rect(wx, 138, 6, 14, { sw: 1.0, col: 0, op: 0.62, delay: 0.32 + i * 0.03 }));
      });

      // Avenue trees
      [126, 158, 402, 434].forEach((tx, i) => {
        p.push(line(tx, 174, tx, 150, { sw: 1.2, col: 0, op: 0.72, delay: 0.28 + i * 0.04 }));
        p.push(rect(tx - 10, 128, 20, 22, { sw: 1.05, col: 1, op: 0.72, delay: 0.34 + i * 0.04 }));
        p.push(box(tx - 3, 135, 3, 3, { col: i % 2 === 0 ? 1 : 2, op: 0.9, delay: 0.4 + i * 0.04 }));
      });
      return p;
    }

    // SCENE 02: Timeline Row + Amber Beacon -> Detail Sheet
    function buildScene2Primitives() {
      const p = [];
      // Left timeline frame
      p.push(rect(32, 40, 290, 184, { sw: 1.3, col: 0, op: 0.68, delay: 0.05 }));
      p.push(line(32, 72, 322, 72, { sw: 1.05, col: 0, op: 0.4, delay: 0.1 }));

      const rows = [118, 178];
      rows.forEach((ry, idx) => {
        p.push(rect(46, ry - 9, 36, 18, { sw: 1.1, col: idx === 0 ? 1 : 0, op: 0.75, delay: 0.16 + idx * 0.08 }));
        p.push(line(94, ry, 304, ry, { sw: 1.5, col: 0, op: 0.36, delay: 0.22 + idx * 0.08 }));

        [116, 154, 194, 232].forEach((tx, ti) => {
          p.push(line(tx, ry - 8, tx, ry + 8, { sw: 1.7, col: 1, op: 0.82, delay: 0.28 + ti * 0.04 }));
        });

        if (idx === 0) {
          p.push(line(274, ry - 12, 274, ry + 12, { sw: 2.6, col: 2, op: 1.0, beacon: 1, delay: 0.42 }));
          p.push(box(269, ry - 20, 10, 4, { col: 2, op: 0.98, beacon: 1, delay: 0.46 }));
        } else {
          p.push(line(264, ry - 8, 264, ry + 8, { sw: 1.7, col: 1, op: 0.85, delay: 0.38 }));
        }
      });

      // Right Detail Sheet wireframe
      p.push(rect(348, 32, 180, 200, { sw: 1.35, col: 1, op: 0.85, delay: 0.32 }));
      p.push(line(348, 62, 528, 62, { sw: 1.05, col: 1, op: 0.48, delay: 0.36 }));
      p.push(box(360, 42, 6, 10, { col: 2, op: 0.96, beacon: 1, delay: 0.42 }));
      p.push(line(374, 47, 466, 47, { sw: 1.6, col: 0, op: 0.86, delay: 0.45 }));

      p.push(rect(360, 76, 156, 32, { sw: 1.1, col: 2, op: 0.72, delay: 0.48 }));
      p.push(line(370, 88, 450, 88, { sw: 1.3, col: 2, op: 0.88, delay: 0.52 }));
      p.push(line(370, 99, 496, 99, { sw: 1.0, col: 0, op: 0.56, delay: 0.55 }));

      [126, 144, 162].forEach((ly, i) => {
        p.push(box(360, ly - 2, 4, 4, { col: 1, op: 0.9, delay: 0.58 + i * 0.05 }));
        p.push(line(370, ly, 502 - i * 16, ly, { sw: 1.2, col: 0, op: 0.72, delay: 0.6 + i * 0.05 }));
      });

      p.push(rect(360, 180, 156, 40, { sw: 1.0, col: 0, op: 0.44, delay: 0.66 }));
      p.push(line(370, 194, 444, 194, { sw: 1.2, col: 1, op: 0.8, delay: 0.7 }));
      p.push(line(370, 208, 494, 208, { sw: 1.0, col: 0, op: 0.52, delay: 0.74 }));
      return p;
    }

    // SCENE 03: Bottom Mini-Dock (FEED | LINE | LIST | ⌘K) + Human & AI Outputs
    function buildScene3Primitives() {
      const p = [];
      // Top two clean cards: Human (Browser) & AI (MCP / llms.txt)
      p.push(rect(74, 38, 190, 92, { sw: 1.35, col: 1, op: 0.88, delay: 0.14 }));
      p.push(line(90, 62, 168, 62, { sw: 1.5, col: 1, op: 0.88, delay: 0.2 }));
      p.push(line(90, 84, 240, 84, { sw: 1.1, col: 0, op: 0.55, delay: 0.24 }));
      p.push(line(90, 100, 212, 100, { sw: 1.1, col: 0, op: 0.42, delay: 0.28 }));
      p.push(box(236, 52, 8, 8, { col: 1, op: 0.92, delay: 0.3 }));

      p.push(rect(296, 38, 190, 92, { sw: 1.35, col: 2, op: 0.84, delay: 0.18 }));
      p.push(line(312, 62, 396, 62, { sw: 1.5, col: 2, op: 0.92, delay: 0.24 }));
      p.push(line(312, 84, 462, 84, { sw: 1.1, col: 0, op: 0.55, delay: 0.28 }));
      p.push(line(312, 100, 434, 100, { sw: 1.1, col: 0, op: 0.42, delay: 0.32 }));
      p.push(box(458, 52, 8, 8, { col: 2, op: 0.96, beacon: 1, delay: 0.34 }));

      // Connector traces down to Mini-Dock
      p.push(line(169, 130, 169, 178, { sw: 1.1, col: 1, op: 0.55, dashed: 1, delay: 0.34 }));
      p.push(line(391, 130, 391, 178, { sw: 1.1, col: 2, op: 0.55, dashed: 1, delay: 0.36 }));

      // Bottom Mini-Dock (FEED | LINE | LIST | ⌘K)
      p.push(rect(128, 184, 304, 42, { sw: 1.45, col: 1, op: 0.9, delay: 0.22 }));
      p.push(line(204, 192, 204, 218, { sw: 1.0, col: 0, op: 0.32, delay: 0.28 }));
      p.push(line(280, 192, 280, 218, { sw: 1.0, col: 0, op: 0.32, delay: 0.3 }));
      p.push(line(356, 192, 356, 218, { sw: 1.1, col: 1, op: 0.55, delay: 0.32 }));
      p.push(box(144, 202, 5, 5, { col: 0, op: 0.72, delay: 0.36 }));
      p.push(box(220, 202, 5, 5, { col: 1, op: 0.95, delay: 0.38 }));
      p.push(box(296, 202, 5, 5, { col: 0, op: 0.72, delay: 0.4 }));
      p.push(box(372, 201, 7, 7, { col: 2, op: 0.98, beacon: 1, delay: 0.44 }));
      return p;
    }

    function drawTag(x, y, text, colIdx, alpha, align, pal) {
      if (alpha <= 0.02) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = "600 9.5px 'JetBrains Mono', ui-monospace, monospace";
      ctx.textAlign = align || 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pal.colors[colIdx] || pal.colors[0];
      ctx.fillText(text, Math.round(x), Math.round(y));
      ctx.restore();
    }

    function drawPixelCursor(x, y, clickPulse, pal) {
      const px = Math.round(x * 2) * 0.5;
      const py = Math.round(y * 2) * 0.5;
      ctx.save();
      if (clickPulse > 0.01 && clickPulse < 0.99) {
        const r1 = 4 + easeOutCubic(clickPulse) * 14;
        ctx.globalAlpha = (1 - clickPulse) * 0.85;
        ctx.strokeStyle = pal.colors[2];
        ctx.lineWidth = 1.3;
        ctx.strokeRect(px - r1, py - r1, r1 * 2, r1 * 2);
      }
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = pal.cursorOutline;
      ctx.fillRect(px - 2, py - 2, 11, 12);
      ctx.fillStyle = pal.colors[0];
      ctx.fillRect(px, py, 2, 9);
      ctx.fillRect(px + 2, py + 2, 2, 5);
      ctx.fillRect(px + 4, py + 4, 2, 3);
      ctx.fillRect(px + 6, py + 5, 2, 2);
      ctx.fillStyle = pal.colors[2];
      ctx.fillRect(px, py, 2, 2);
      ctx.restore();
    }

    function drawVoxelBlock(x, y, size, colIdx, alpha, bStyle, pal) {
      if (alpha <= 0.02) return;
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
        return;
      }
      if (bStyle === 1) {
        const aura = size + 3.4;
        ctx.globalAlpha = alpha * 0.16;
        ctx.fillStyle = col;
        ctx.fillRect(px - aura * 0.5, py - aura * 0.5, aura, aura);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = shade;
        ctx.fillRect(px - half, py - half, size, size);
        ctx.fillStyle = col;
        ctx.fillRect(px - half, py - half, size, size * 0.72);
        return;
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = col;
      ctx.fillRect(px - half, py - half, size, size);
    }

    const SCENES = [
      {
        stepCode: '01',
        title: '散らばる国の公開資料をひとつの線表へ',
        sub: `文部科学省や内閣府、国会などの${councilCount}会議体・${meetingCount}回を${themeCount}つのテーマと時系列で整理しています。`,
        duration: 5.2,
        primitives: buildScene1Primitives(),
        staticActT: 0.65,
        renderOverlay(actT, simTime, pal) {
          const a = smoothstep(0.0, 0.2, actT);
          drawTag(280, 236, `${councilCount} COUNCILS · ${meetingCount} MEETINGS`, 1, 0.88 * a, 'center', pal);
          drawTag(110, 88, 'MEXT', 0, 0.58 * a, 'center', pal);
          drawTag(450, 88, 'DIET / WARP', 0, 0.58 * a, 'center', pal);
          const pulse = 0.7 + 0.3 * Math.sin(simTime * 4.2);
          drawVoxelBlock(280, 31, 4.4, 2, pulse * a, 1, pal);
          drawVoxelBlock(412, 214, 4.6, 2, pulse * a, 1, pal);
        },
      },
      {
        stepCode: '02',
        title: '線表の印を押すと要点と公式資料が開く',
        sub: `議事録より先に配付資料が公開された会議（${pendingCount}回）はオレンジ色で表示しています。開いた画面で前回からの変化や公式PDFを確認できます。`,
        duration: 5.8,
        primitives: buildScene2Primitives(),
        staticActT: 0.76,
        renderOverlay(actT, simTime, pal) {
          const a = smoothstep(0.0, 0.15, actT);
          drawTag(46, 56, 'TIMELINE', 0, 0.76 * a, 'left', pal);
          drawTag(274, 88, 'NEW', 2, 0.96 * a, 'center', pal);

          const moveU = easeInOutCubic(smoothstep(0.08, 0.4, actT));
          const curX = lerp(154, 274, moveU);
          const curY = lerp(124, 118, moveU);
          const clickPulse = smoothstep(0.42, 0.68, actT);

          const pulse = 0.72 + 0.28 * Math.sin(simTime * 5.2);
          drawVoxelBlock(274, 118, 5.2, 2, pulse * a, 1, pal);

          const openT = easeOutCubic(smoothstep(0.44, 0.72, actT));
          if (openT > 0.01) {
            ctx.save();
            ctx.strokeStyle = pal.colors[2];
            ctx.lineWidth = 1.3;
            ctx.setLineDash([3, 3]);
            ctx.globalAlpha = 0.85 * openT;
            ctx.beginPath();
            ctx.moveTo(282, 118);
            ctx.lineTo(lerp(282, 348, openT), 118);
            ctx.stroke();
            ctx.fillStyle = pal.softSignal;
            ctx.globalAlpha = openT;
            ctx.fillRect(360, 76, 156 * openT, 32);
            ctx.restore();
            drawTag(486, 47, 'PDF', 2, 0.94 * openT, 'left', pal);
          }

          drawPixelCursor(curX, curY, clickPulse, pal);
        },
      },
      {
        stepCode: '03',
        title: '画面で探すだけでなく手元のAIからも参照できる',
        sub: '画面下の操作バーでフィード・線表・一覧表の切替や検索（⌘K）ができます。ClaudeやChatGPTなどのAI連携にも対応しています。',
        duration: 5.4,
        primitives: buildScene3Primitives(),
        staticActT: 0.74,
        renderOverlay(actT, simTime, pal) {
          const a = smoothstep(0.0, 0.16, actT);
          drawTag(90, 52, 'FOR HUMANS', 1, 0.9 * a, 'left', pal);
          drawTag(312, 52, 'FOR AI · MCP', 2, 0.92 * a, 'left', pal);
          drawTag(174, 205, 'FEED', 0, 0.78 * a, 'center', pal);
          drawTag(250, 205, 'LINE', 1, 0.96 * a, 'center', pal);
          drawTag(326, 205, 'LIST', 0, 0.78 * a, 'center', pal);
          drawTag(404, 205, '⌘K', 2, 0.96 * a, 'center', pal);

          const moveU = easeInOutCubic(smoothstep(0.14, 0.5, actT));
          const curX = lerp(246, 396, moveU);
          const curY = lerp(205, 205, moveU) - Math.sin(moveU * Math.PI) * 14;
          const clickPulse = smoothstep(0.52, 0.76, actT);

          const popT = easeOutCubic(smoothstep(0.54, 0.74, actT));
          if (popT > 0.02) {
            ctx.save();
            ctx.fillStyle = pal.softBrand;
            ctx.globalAlpha = popT;
            ctx.fillRect(205, 185, 74, 40);
            ctx.restore();
          }

          drawPixelCursor(curX, curY, clickPulse, pal);
        },
      },
    ];

    const LOGICAL_W = 560;
    const LOGICAL_H = 264;
    const MORPH_DURATION = 0.95;
    const POOL_SIZE = 108;

    const rand = mulberry32(20261206);
    const slots = Array.from({ length: POOL_SIZE }, (_, i) => ({
      sx: 70 + rand() * 420,
      sy: 40 + rand() * 184,
      size: 2.0 + rand() * 1.8,
      colIdx: i % 5 === 0 ? 2 : i % 2 === 0 ? 1 : 0,
      bStyle: i % 5 === 0 ? 1 : i % 3 === 0 ? 2 : 0,
      rot0: (rand() - 0.5) * 1.1,
      swirlSign: rand() < 0.5 ? 1 : -1,
      swirlAmp: 14 + rand() * 20,
      stagger: ((i / POOL_SIZE) * 0.3 + rand() * 0.1) % 0.38,
    }));

    function normalizePrimitives(list) {
      return (list || []).map((p) => {
        if (p.kind === 0) {
          return {
            kind: 0,
            x1: p.a, y1: p.b, x2: p.c, y2: p.d,
            tx: (p.a + p.c) * 0.5, ty: (p.b + p.d) * 0.5,
            len: Math.hypot(p.c - p.a, p.d - p.b),
            angle: Math.atan2(p.d - p.b, p.c - p.a),
            sw: p.sw ?? 1.25, col: p.col ?? 0, op: p.op ?? 0.9,
            dashed: p.dashed ?? 0, beacon: p.beacon ?? 0, delay: p.delay ?? null,
          };
        }
        return {
          kind: p.kind,
          rx: p.a, ry: p.b, rw: p.c, rh: p.d,
          tx: p.a + p.c * 0.5, ty: p.b + p.d * 0.5,
          len: Math.hypot(p.c, p.d), angle: 0,
          sw: p.sw ?? 1.2, col: p.col ?? 0, op: p.op ?? 0.9,
          dashed: 0, beacon: p.beacon ?? 0, delay: p.delay ?? null,
        };
      });
    }

    const compiledScenes = SCENES.map((sc) => ({ ...sc, items: normalizePrimitives(sc.primitives) }));

    let curDpr = 0;
    function syncBackingStore() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      if (dpr === curDpr) return;
      curDpr = dpr;
      canvas.width = Math.round(LOGICAL_W * dpr);
      canvas.height = Math.round(LOGICAL_H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const reducedMq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    let reducedMotion = Boolean(reducedMq && reducedMq.matches);
    let playing = !reducedMotion;
    let isOpen = false;
    let sceneIdx = 0;
    let prevSceneIdx = -1;
    let sceneElapsed = 0;
    let simTime = 0;
    let rafId = 0;
    let lastTs = 0;

    function getSlotPoint(idx, slotIdx) {
      const s = slots[slotIdx];
      if (idx < 0 || !compiledScenes[idx] || slotIdx >= compiledScenes[idx].items.length) {
        return { x: s.sx, y: s.sy, isPrim: false, item: null };
      }
      const it = compiledScenes[idx].items[slotIdx];
      return { x: it.tx, y: it.ty, isPrim: true, item: it };
    }

    function drawPrimitive(it, x, y, formT, rot0, pal) {
      if (formT <= 0.01) return;
      const col = pal.colors[it.col] || pal.colors[0];
      ctx.save();
      ctx.lineCap = 'square';
      ctx.lineJoin = 'miter';
      ctx.globalAlpha = it.op * formT;
      if (it.beacon && formT > 0.55) {
        ctx.shadowColor = pal.glow;
        ctx.shadowBlur = 6 * smoothstep(0.55, 1, formT);
      }
      if (it.kind === 0) {
        const halfLen = it.len * 0.5 * (0.14 + 0.86 * easeOutCubic(formT));
        const ang = it.angle + rot0 * (1 - formT) * (1 - formT);
        const dx = Math.cos(ang) * halfLen;
        const dy = Math.sin(ang) * halfLen;
        ctx.strokeStyle = col;
        ctx.lineWidth = it.sw;
        ctx.setLineDash(it.dashed ? [2, 4] : []);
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

    function syncChrome() {
      const sc = compiledScenes[sceneIdx];
      dialogEl.setAttribute('data-playing', String(playing));
      if (capStepEl) capStepEl.textContent = sc.stepCode;
      if (capTitleEl) capTitleEl.textContent = sc.title;
      if (capSubEl) capSubEl.textContent = sc.sub;
      chapBtns.forEach((btn, i) => {
        btn.setAttribute('aria-current', String(i === sceneIdx));
        btn.setAttribute('data-done', String(i < sceneIdx));
      });
    }

    function renderFrame() {
      syncBackingStore();
      ctx.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
      const pal = getPalette();
      const curSc = compiledScenes[sceneIdx];
      const morphRaw = reducedMotion ? 1 : clamp(sceneElapsed / MORPH_DURATION, 0, 1);

      for (let i = 0; i < POOL_SIZE; i++) {
        const s = slots[i];
        const fromPt = getSlotPoint(prevSceneIdx, i);
        const toPt = getSlotPoint(sceneIdx, i);
        if (!fromPt.isPrim && !toPt.isPrim) continue;

        const stagger = toPt.item && toPt.item.delay !== null ? toPt.item.delay * 0.34 : s.stagger;
        const localU = easeInOutCubic(clamp((morphRaw - stagger) / (1 - stagger), 0, 1));
        const inv = 1 - localU;
        const dx = toPt.x - fromPt.x;
        const dy = toPt.y - fromPt.y;
        const dist = Math.hypot(dx, dy) || 1;
        const nx = (-dy / dist) * s.swirlSign;
        const ny = (dx / dist) * s.swirlSign;
        const bend = s.swirlAmp * inv * localU * 2.0;
        const ctrlX = (fromPt.x + toPt.x) * 0.5 + nx * bend;
        const ctrlY = (fromPt.y + toPt.y) * 0.5 + ny * bend;

        const x = inv * inv * fromPt.x + 2 * inv * localU * ctrlX + localU * localU * toPt.x;
        const y = inv * inv * fromPt.y + 2 * inv * localU * ctrlY + localU * localU * toPt.y;

        if (fromPt.isPrim && prevSceneIdx !== sceneIdx && localU < 0.42) {
          drawPrimitive(fromPt.item, x, y, 1 - smoothstep(0.0, 0.36, localU), s.rot0, pal);
        }

        const voxelAlpha =
          prevSceneIdx === sceneIdx && reducedMotion
            ? 0
            : Math.sin(localU * Math.PI) * 0.9 * (1 - smoothstep(0.55, 0.92, localU));

        if (voxelAlpha > 0.02) {
          const colIdx = toPt.item ? toPt.item.col : s.colIdx;
          const bStyle = toPt.item && toPt.item.beacon ? 1 : toPt.item && toPt.item.kind === 1 ? 2 : s.bStyle;
          drawVoxelBlock(x, y, s.size * 1.1, colIdx, voxelAlpha, bStyle, pal);
        }

        if (toPt.isPrim) {
          const formT = prevSceneIdx === sceneIdx && reducedMotion ? 1 : smoothstep(0.28, 0.96, localU);
          drawPrimitive(toPt.item, x, y, formT, s.rot0, pal);
        }
      }

      if (typeof curSc.renderOverlay === 'function') {
        const actDur = Math.max(0.5, curSc.duration - MORPH_DURATION);
        const actT = reducedMotion ? curSc.staticActT : clamp((sceneElapsed - MORPH_DURATION * 0.72) / actDur, 0, 1);
        if (actT > 0) {
          ctx.save();
          curSc.renderOverlay(actT, simTime, pal);
          ctx.restore();
        }
      }

      const prog = clamp(sceneElapsed / curSc.duration, 0, 1);
      chapFills.forEach((el, i) => {
        if (i < sceneIdx) el.style.width = '100%';
        else if (i === sceneIdx) el.style.width = `${(prog * 100).toFixed(1)}%`;
        else el.style.width = '0%';
      });
    }

    function tick(ts) {
      rafId = 0;
      if (!isOpen || document.hidden || !playing) return;
      const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 1 / 60;
      lastTs = ts;
      simTime += dt;
      sceneElapsed += dt;

      const curSc = compiledScenes[sceneIdx];
      if (sceneElapsed >= curSc.duration) {
        prevSceneIdx = sceneIdx;
        sceneIdx = (sceneIdx + 1) % compiledScenes.length;
        sceneElapsed = 0;
        syncChrome();
      }
      renderFrame();
      if (isOpen && playing && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    }

    function startLoop() {
      if (!isOpen || document.hidden || !playing || rafId) return;
      lastTs = 0;
      rafId = window.requestAnimationFrame(tick);
    }

    function stopLoop() {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastTs = 0;
    }

    function goToScene(nextIdx) {
      prevSceneIdx = sceneIdx;
      sceneIdx = ((nextIdx % compiledScenes.length) + compiledScenes.length) % compiledScenes.length;
      sceneElapsed = reducedMotion ? MORPH_DURATION + 1.0 : 0;
      syncChrome();
      renderFrame();
      if (playing) startLoop();
    }

    const SESSION_SEEN_KEY = 'aramashi:intro-seen-session:v1';

    function readSessionSeen() {
      try {
        return sessionStorage.getItem(SESSION_SEEN_KEY) === '1';
      } catch {
        return false;
      }
    }

    function markSessionSeen() {
      try {
        sessionStorage.setItem(SESSION_SEEN_KEY, '1');
      } catch {}
    }

    function readHidePref() {
      try {
        const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
        return Boolean(raw.hideIntroModal);
      } catch {
        return false;
      }
    }

    function saveHidePref(hide) {
      try {
        const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
        raw.hideIntroModal = Boolean(hide);
        localStorage.setItem(PREF_KEY, JSON.stringify(raw));
      } catch {}
    }

    function openModal() {
      isOpen = true;
      markSessionSeen();
      if (dontShowInput) dontShowInput.checked = readHidePref();
      prevSceneIdx = -1;
      sceneIdx = 0;
      sceneElapsed = reducedMotion ? MORPH_DURATION + 1.0 : 0;
      playing = !reducedMotion;
      backdrop.setAttribute('data-open', 'true');
      backdrop.setAttribute('aria-hidden', 'false');
      syncChrome();
      renderFrame();
      if (playing) startLoop();
    }

    function closeModal() {
      isOpen = false;
      markSessionSeen();
      if (dontShowInput) saveHidePref(dontShowInput.checked);
      backdrop.setAttribute('data-open', 'false');
      backdrop.setAttribute('aria-hidden', 'true');
      stopLoop();
    }

    stageEl.addEventListener('click', () => {
      playing = !playing;
      if (playing) reducedMotion = false;
      syncChrome();
      if (playing) startLoop();
      else {
        stopLoop();
        renderFrame();
      }
    });

    chapBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        goToScene(Number(btn.getAttribute('data-intro-scene') || '0'));
      });
    });

    closeX?.addEventListener('click', closeModal);
    enterBtn?.addEventListener('click', closeModal);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen) {
        e.stopPropagation();
        closeModal();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopLoop();
      else if (isOpen && playing) startLoop();
    });

    window.addEventListener('aramashi-prefs-change', () => {
      if (isOpen) renderFrame();
    });

    window.addEventListener('open-aramashi-intro', openModal);
    return { openModal };
  };
  controller = init() || { openModal: () => {} };
  return controller;
}
