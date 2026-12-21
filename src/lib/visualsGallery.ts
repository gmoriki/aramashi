/**
 * 「図解」ギャラリー描画エンジン（aramashi Clean Voxel 建築製図スタイル）
 *
 * 7つの図版を静かな図録（ギャラリー）として描画・制御する:
 *   01. 最近の動きと更新履歴（直近4週の開催ペース・所管別ボリューム・解説ログ）
 *   02. 直近の論点ネットワーク（直近3ヶ月／半年の概念共起 × 会議体ブリッジ × 急上昇Log-Odds）
 *   03. 収録データの見取り図（全収録会議の4視点分布）
 *   04. 語彙の時代推移（論点ごとの実測出現率ボクセル年表）
 *   05. 議論の配置図（45次元文書ベクトル → 2次元配置、年代単色階調＋琥珀、所管連動）
 *   06. 語り口の変化（理念・制度 / データ・実装 / AI・デジタル の実測％推移：全審議会 & 常設5会議体）
 *   07. 所管横断の近接関係と会議構成（異なる所管間のコサイン類似度上位ペア ＆ 時代別構成比）
 */

import '../styles/visuals.css';
import { sessionText } from './roadmap';
import { mountArchiveMap, type ArchiveMapController, type ArchiveMapPayload } from './archiveMapCanvas';
import {
  mountRecentNetwork,
  type NetworkRoleFilter,
  type RecentNetworkController,
} from './recentNetworkCanvas';
import { mountBlueprintThumbs, type BlueprintThumbController } from './visualsBlueprintThumb';
import {
  DEFAULT_VISUAL_SLUG,
  findVisualPlate,
  getActiveVisualPlates,
  withVisualStats,
  visualPlateUrl,
  type VisualPlateDef,
} from './visualsCatalog';

export interface VisualsMatrixRow {
  name: string;
  kws: string;
  total: number;
  meanYear: number;
  isRecent: boolean;
  counts: number[];
  rates: number[];
  sampleIds: string[];
  samples: string[];
}

export interface VisualsCluster {
  id: number;
  name: string;
  isEmerging: boolean;
  count: number;
  avgYear: number;
  topWords: string[];
  mx: number;
  my: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface VisualsYearlyReg {
  y: number;
  n: number;
  cn: number;
  all: [number, number, number];
  core: [number, number, number];
}

export interface VisualsTwin {
  sim: number;
  c1Id: string;
  c1: string;
  g1: string;
  c2Id: string;
  c2: string;
  g2: string;
}

export interface VisualsEraComp {
  label: string;
  total: number;
  corePct: number;
  otherPct: number;
  panelCabinetPct: number;
}

// [x, y, year, eraBand, topic, cIdx, groupIdx, id, date, headline, kws]
export type PackedVisualPoint = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  string,
  string,
  string,
  string,
];

export interface VisualsUpdateSample {
  id: string;
  council: string;
  groupId?: string;
  groupName?: string;
  headline: string;
  date: string;
}

export interface VisualsWeeklyBucket {
  start: string;
  end: string;
  label: string;
  meetingCount: number;
  meetings: VisualsUpdateSample[];
}

export interface VisualsGroupCoverage {
  id: string;
  name: string;
  total: number;
  detailed: number;
  pct: number;
}

export interface VisualsUpdateDay {
  date: string;
  count: number;
  items: {
    id: string;
    councilName: string;
    heading: string;
    date: string;
    headline: string;
    enrichedAt?: string;
  }[];
}

export interface VisualsUpdates {
  collectedAt: string;
  latestEnrichedAt: string;
  totalMeetings: number;
  totalDetailed: number;
  coverage: { year: string; total: number; detailed: number; pct: number };
  weekly4: VisualsWeeklyBucket[];
  groupCoverage: VisualsGroupCoverage[];
  days: VisualsUpdateDay[];
}

export interface VisualsNetworkTheme {
  slug: string;
  label: string;
}

// [meetingId, date, councilShort, isMinutesFlag(0|1), snippet]
export type VisualsNetworkEvidence = [string, string, string, number, string];

export interface VisualsNetworkNode {
  id: number;
  term: string;
  meetings: number;
  councils: number;
  groups: number;
  minutesCount: number;
  logOddsZ: number;
  isRising: boolean;
  isBridge: boolean;
  themeIdx: number;
  x: number;
  y: number;
  topCouncils: [string, string, number][];
  evidence: VisualsNetworkEvidence[];
}

export interface VisualsNetworkEdge {
  s: number;
  t: number;
  co: number;
  weight: number;
  sharedCouncils: number;
  isCrossGroup: boolean;
  sampleMeetings: string[];
  meetingIds?: string[];
}

export interface VisualsNetworkZone {
  themeIdx: number;
  slug: string;
  label: string;
  cx: number;
  cy: number;
  count: number;
}

export interface VisualsNetworkWindow {
  label: string;
  startDate: string;
  endDate: string;
  meetingCount: number;
  councilCount: number;
  minutesCount: number;
  detailedCount: number;
  zones: VisualsNetworkZone[];
  nodes: VisualsNetworkNode[];
  edges: VisualsNetworkEdge[];
}

export interface VisualsRecentNetwork {
  meetingLabels?: Record<string, [string, string, number | null, string?, (string | null)?]>;
  themes: VisualsNetworkTheme[];
  windows: Record<string, VisualsNetworkWindow>;
}

export interface VisualsPayload {
  schemaVersion: string;
  generatedAt: string;
  collectedAt: string;
  meta: {
    totalMeetings: number;
    vectorizedMeetings: number;
    coreMeetings: number;
    dietSeparated: number;
    emptySeparated: number;
    minYear: number;
    maxYear: number;
    vocabSize: number;
    lsaDims: number;
    tsneTrustworthiness: number;
  };
  groups: { id: string; name: string }[];
  councils: [string, string, number][]; // [councilId, shortLabel, groupIdx]
  years: number[];
  yrTotals: number[];
  matrixRows: VisualsMatrixRow[];
  clusters: VisualsCluster[];
  points: PackedVisualPoint[];
  yearlyReg: VisualsYearlyReg[];
  regWords: { delib: string; impl: string; aid: string };
  twins: VisualsTwin[];
  eraComposition: VisualsEraComp[];
  updates?: VisualsUpdates;
  recentNetwork?: VisualsRecentNetwork;
}

export interface VisualsGalleryScope {
  group: string;
  council: string;
}

export interface VisualsDockState {
  index: number;
  total: number;
  num: string;
  slug: string;
  title: string;
  showAll: boolean;
  fullscreen: boolean;
}

export interface VisualsGalleryOptions {
  container: HTMLElement;
  data: VisualsPayload;
  archiveMapData?: ArchiveMapPayload | null;
  initialSlug?: string;
  initialShowAll?: boolean;
  basePath?: string;
  syncPathMode?: 'dedicated' | 'hash' | 'none';
  onOpenMeeting: (meetingId: string) => void;
  onJumpCouncil: (councilId: string) => void;
  onJumpGroup?: (groupId: string) => void;
  onClearScope: () => void;
  onSwitchTimeline: () => void;
  onStateChange?: (st: VisualsDockState) => void;
  onNotify?: (msg: string) => void;
}

export interface VisualsGalleryApi {
  setScope: (scope: VisualsGalleryScope) => void;
  selectSlug: (slug: string, opts?: { pushHistory?: boolean }) => void;
  stepPlate: (delta: -1 | 1) => void;
  toggleAllPlates: () => void;
  toggleFullscreen: (plateId?: string) => void;
  exitFullscreen: () => void;
  getDockState: () => VisualsDockState;
  redraw: () => void;
  destroy: () => void;
}

interface Palette {
  isDark: boolean;
  grid: string;
  axis: string;
  cross: string;
  tagBg: string;
  tagBorder: string;
  ink1: string;
  ink2: string;
  ink3: string;
  brand: string;
  signal: string;
  vx: [string, string, string, string, string];
  vxTop: [string, string, string, string, string];
}

function escHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const fmt = (n: number) => n.toLocaleString('ja-JP');

function getPalette(root: HTMLElement): Palette {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const cs = getComputedStyle(root);
  const g = (k: string, fb: string) => cs.getPropertyValue(k).trim() || fb;
  return {
    isDark,
    grid: g('--vg-grid', isDark ? 'rgba(231,238,234,0.09)' : 'rgba(22,29,25,0.085)'),
    axis: g('--vg-axis', isDark ? 'rgba(231,238,234,0.26)' : 'rgba(22,29,25,0.25)'),
    cross: g('--vg-cross', isDark ? 'rgba(92,196,152,0.54)' : 'rgba(22,89,64,0.42)'),
    tagBg: g('--vg-tag-bg', isDark ? 'rgba(9,21,16,0.90)' : 'rgba(252,252,250,0.93)'),
    tagBorder: g('--vg-tag-border', isDark ? 'rgba(231,238,234,0.24)' : '#b8c7be'),
    ink1: g('--vg-ink-1', isDark ? '#f1f4f2' : '#171b18'),
    ink2: g('--vg-ink-2', isDark ? '#b6c2ba' : '#455249'),
    ink3: g('--vg-ink-3', isDark ? '#85948a' : '#5f6d63'),
    brand: g('--vg-brand', isDark ? '#5cc498' : '#165940'),
    signal: g('--vg-signal', isDark ? '#fbbf24' : '#9a4706'),
    vx: [
      g('--vg-vx-0', isDark ? '#395346' : '#b2bfb7'),
      g('--vg-vx-1', isDark ? '#5a7a6a' : '#7c9186'),
      g('--vg-vx-2', isDark ? '#9db2a6' : '#496356'),
      g('--vg-vx-3', isDark ? '#5cc498' : '#165940'),
      g('--vg-vx-4', isDark ? '#f59e0b' : '#b45309'),
    ],
    vxTop: [
      g('--vg-vx-0-top', isDark ? '#567666' : '#d1dbd5'),
      g('--vg-vx-1-top', isDark ? '#82a493' : '#a4b8ad'),
      g('--vg-vx-2-top', isDark ? '#d6e2db' : '#749082'),
      g('--vg-vx-3-top', isDark ? '#a2efd2' : '#3da27b'),
      g('--vg-vx-4-top', isDark ? '#fde08a' : '#f59e0b'),
    ],
  };
}

function drawVoxelRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  body: string,
  top: string,
  alpha = 1,
): void {
  const bx = Math.round(x * 2) * 0.5;
  const by = Math.round(y * 2) * 0.5;
  const th = Math.max(1.2, Math.round(h * 0.34 * 2) * 0.5);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = body;
  ctx.fillRect(bx, by, w, h);
  if (alpha > 0.25) {
    ctx.globalAlpha = Math.min(1, alpha * 0.92);
    ctx.fillStyle = top;
    ctx.fillRect(bx, by, w, th);
  }
}

function setupCanvasDpr(canvas: HTMLCanvasElement, logicalW: number, logicalH: number): CanvasRenderingContext2D | null {
  if (canvas.closest('.vg-plate-hidden')) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const fsSection = canvas.closest('.vg-section.vg-is-fullscreen');
  if (fsSection && !canvas.classList.contains('vg-canvas-compact')) {
    const scrollBox = canvas.parentElement;
    if (scrollBox) {
      const availW = Math.floor(scrollBox.clientWidth - 4);
      const availH = Math.floor(scrollBox.clientHeight - 4);
      if (availW < 40) return null;
      if (window.innerWidth <= 720) {
        // Narrow portrait mobile fullscreen: preserve readable text scale (~730–960px wide)
        // with horizontal scroll instead of crushing 960px plates into unreadable 300px strips.
        const targetH = Math.max(260, Math.min(440, Math.floor(window.innerHeight * 0.56)));
        const readableScale = Math.max(720 / logicalW, Math.min(1, targetH / logicalH));
        const fitW = Math.round(logicalW * readableScale);
        const fitH = Math.round(logicalH * readableScale);
        canvas.style.width = `${fitW}px`;
        canvas.style.height = `${fitH}px`;
      } else {
        if (availH < 40) return null;
        const fitScale = Math.min(availW / logicalW, availH / logicalH);
        const fitW = Math.max(120, Math.floor(logicalW * fitScale));
        const fitH = Math.max(60, Math.floor(logicalH * fitScale));
        canvas.style.width = `${fitW}px`;
        canvas.style.height = `${fitH}px`;
      }
    }
  } else {
    if (canvas.style.width) canvas.style.width = '';
    if (canvas.style.height) canvas.style.height = '';
  }
  const rectW = canvas.getBoundingClientRect().width || logicalW;
  const scale = Math.min(window.devicePixelRatio || 1, 2.5) * Math.max(1, rectW / logicalW);
  const targetW = Math.round(logicalW * scale);
  const targetH = Math.round(logicalH * scale);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  return ctx;
}

const ARROW_SVG = `<svg class="vg-arrow" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><line x1="2.5" y1="8" x2="12.5" y2="8" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" /><path d="M9 4.25L12.75 8L9 11.75" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter" /></svg>`;
const LINK_SVG = `<svg class="vg-act-ico vg-ico-link" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.7 9.3a3.1 3.1 0 0 0 4.4.1l1.8-1.8a3.1 3.1 0 0 0-4.4-4.4L7.4 4.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /><path d="M9.3 6.7a3.1 3.1 0 0 0-4.4-.1L3.1 8.4a3.1 3.1 0 0 0 4.4 4.4l1.1-1.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>`;
const CHECK_SVG = `<svg class="vg-act-ico vg-ico-check" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.2 8.4L6.4 11.6L12.8 4.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>`;
const EXPAND_SVG = `<svg class="vg-act-ico" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5H13.5V6M13.5 10V13.5H10M6 13.5H2.5V10" stroke="currentColor" stroke-width="1.45" stroke-linecap="square" /></svg>`;
const MONITOR_FS_SVG = `<svg class="vg-act-ico" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="2.5" width="12" height="8.5" rx="1" stroke="currentColor" stroke-width="1.35" /><path d="M5.5 13.5H10.5M8 11V13.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="square" /></svg>`;
const CLOSE_SVG = `<svg class="vg-act-ico" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4L12 12M12 4L4 12" stroke="currentColor" stroke-width="1.55" stroke-linecap="square" /></svg>`;

export function mountVisualsGallery(opts: VisualsGalleryOptions): VisualsGalleryApi {
  const {
    container,
    data,
    archiveMapData,
    initialSlug,
    initialShowAll = false,
    basePath = '/',
    syncPathMode = 'dedicated',
    onOpenMeeting,
    onJumpCouncil,
    onJumpGroup,
    onClearScope,
    onSwitchTimeline,
    onStateChange,
    onNotify,
  } = opts;
  const M = data.meta;
  const groupById = new Map(data.groups.map((g, i) => [g.id, { ...g, idx: i }]));
  const councilIdToIdx = new Map(data.councils.map((c, i) => [c[0], i]));
  const hasArchiveMap = Boolean(archiveMapData);
  const shelfItems = getActiveVisualPlates(hasArchiveMap).map((plate) => withVisualStats(plate, data));
  const yearRange = `${M.minYear}年から${M.maxYear}年まで`;
  const latestEra = `2024–${String(M.maxYear).slice(-2)}`;
  const plateBySlug = new Map(shelfItems.map((p) => [p.slug, p]));
  const plateById = new Map(shelfItems.map((p) => [p.plateId, p]));
  const totalPlates = shelfItems.length;
  const totalStr = String(totalPlates).padStart(2, '0');
  const nativeFsSupported = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

  const pActivity = plateBySlug.get('recent-activity')!;
  const pNetwork = plateBySlug.get('recent-network')!;
  const pArchive = plateBySlug.get('archive-map');
  const pMatrix = plateBySlug.get('vocabulary-shift')!;
  const pScatter = plateBySlug.get('discussion-map')!;
  const pRegister = plateBySlug.get('discourse-register')!;
  const pTwins = plateBySlug.get('cross-jurisdiction')!;

  function renderPlateActions(plate: VisualPlateDef): string {
    return `
      <div class="vg-plate-actions">
        <button
          type="button"
          class="vg-action-btn"
          data-vg-copy-url="${escHtml(plate.slug)}"
          title="図版${escHtml(plate.num)}のURLをコピー"
          aria-label="図版${escHtml(plate.num)} ${escHtml(plate.title)}のURLをコピー"
        >
          ${LINK_SVG}${CHECK_SVG}
          <span class="vg-act-label">URL</span>
        </button>
        <button
          type="button"
          class="vg-action-btn"
          data-vg-fs-toggle="${escHtml(plate.plateId)}"
          aria-pressed="false"
          title="全画面で見る (F)"
          aria-label="図版${escHtml(plate.num)} ${escHtml(plate.title)}を全画面で表示"
        >
          ${EXPAND_SVG}
          <span class="vg-act-label">全画面</span>
        </button>
      </div>
    `;
  }

  function renderFsBar(plate: VisualPlateDef): string {
    return `
      <div class="vg-fs-bar" aria-label="全画面表示の操作">
        <div class="vg-fs-left">
          <span class="vg-sec-num tabular">${escHtml(plate.num)}</span>
          <strong class="vg-fs-title">${escHtml(plate.title)}</strong>
        </div>
        <div class="vg-fs-nav" role="group" aria-label="図版の切り替え">
          <button type="button" class="vg-fs-btn" data-vg-fs-prev aria-label="前の図版">← 前</button>
          <span class="vg-fs-pos tabular">${escHtml(plate.num)} / ${totalStr}</span>
          <button type="button" class="vg-fs-btn" data-vg-fs-next aria-label="次の図版">次 →</button>
        </div>
        <div class="vg-fs-right">
          <button
            type="button"
            class="vg-fs-btn"
            data-vg-copy-url="${escHtml(plate.slug)}"
            title="この図解のURLをコピー"
          >
            ${LINK_SVG}${CHECK_SVG}
            <span class="vg-act-label">URL</span>
          </button>
          ${
            nativeFsSupported
              ? `<button type="button" class="vg-fs-btn vg-fs-native-btn" data-vg-native-fs aria-pressed="false" title="OSフルスクリーン切替">
                  ${MONITOR_FS_SVG}
                  <span class="vg-fs-native-label">モニタ全画面</span>
                </button>`
              : ''
          }
          <button type="button" class="vg-fs-btn is-close" data-vg-fs-close aria-label="全画面を閉じる">
            ${CLOSE_SVG}
            <span>閉じる</span>
            <kbd class="vg-fs-kbd">Esc</kbd>
          </button>
        </div>
      </div>
    `;
  }

  const shelfCardsHtml = shelfItems
    .map(
      (item, idx) => `
          <a
            href="${escHtml(visualPlateUrl(item.slug, basePath))}"
            class="vg-shelf-card"
            role="tab"
            data-vg-plate="${escHtml(item.plateId)}"
            data-vg-slug="${escHtml(item.slug)}"
            aria-selected="${idx === 0 ? 'true' : 'false'}"
          >
            <span class="vg-shelf-stage" aria-hidden="true">
              <span class="vg-shelf-num tabular">${item.num}</span>
              <canvas class="vg-shelf-canvas" data-vg-thumb="${item.thumb}" width="220" height="88"></canvas>
            </span>
            <span class="vg-shelf-meta">
              <span class="vg-shelf-title">${escHtml(item.title)}</span>
              <span class="vg-shelf-desc">${escHtml(item.desc)}</span>
            </span>
          </a>`,
    )
    .join('');

  const archivePlateHtml =
    archiveMapData && pArchive
      ? `
      <!-- ${pArchive.num}: Full Dataset Overview (4 perspectives) -->
      <article class="vg-section vg-archive-section" id="${escHtml(pArchive.plateId)}" data-vg-slug="${escHtml(pArchive.slug)}" data-vg-num="${escHtml(pArchive.num)}" aria-labelledby="vg-h-archive">
        ${renderFsBar(pArchive)}
        <div class="vg-sec-head vg-sec-head-row">
          <div class="vg-sec-head-copy">
            <div class="vg-sec-title-wrap">
              <span class="vg-sec-num tabular">${escHtml(pArchive.num)}</span>
              <h3 class="vg-sec-title" id="vg-h-archive">${escHtml(pArchive.title)}</h3>
            </div>
            <p class="vg-sec-sub">${archiveMapData.minYear}年から${archiveMapData.maxYear}年までの全${fmt(archiveMapData.stats.meetings)}回の収録会議を、年別推移・所管別・テーマ別・出典と鮮度の4視点で組み替えて見渡せます。</p>
          </div>
          <div class="vg-sec-head-tools">
            <div class="am-seg" role="group" aria-label="見取り図の切替">
              <button type="button" class="am-seg-btn" data-am-view="years" aria-pressed="true">年別推移</button>
              <button type="button" class="am-seg-btn" data-am-view="groups" aria-pressed="false">所管別</button>
              <button type="button" class="am-seg-btn" data-am-view="themes" aria-pressed="false">テーマ別</button>
              <button type="button" class="am-seg-btn" data-am-view="layers" aria-pressed="false">出典と鮮度</button>
            </div>
            ${renderPlateActions(pArchive)}
          </div>
        </div>
        <div class="vg-plate">
          <div class="vg-legend">
            <div class="vg-legend-items" role="group" aria-label="種別の強調">
              <button type="button" class="vg-leg-btn" data-am-layer="0" aria-pressed="false">
                <span class="am-sq is-pending" aria-hidden="true"></span>
                <span>議事録前 ${fmt(archiveMapData.stats.pending)}</span>
              </button>
              <button type="button" class="vg-leg-btn" data-am-layer="1" aria-pressed="false">
                <span class="am-sq is-detail" aria-hidden="true"></span>
                <span>要点付き ${fmt(archiveMapData.stats.detailedPub)}</span>
              </button>
              <button type="button" class="vg-leg-btn" data-am-layer="2" aria-pressed="false">
                <span class="am-sq is-current" aria-hidden="true"></span>
                <span>現行公式 ${fmt(archiveMapData.stats.current)}</span>
              </button>
              <button type="button" class="vg-leg-btn" data-am-layer="3" aria-pressed="false">
                <span class="am-sq is-kokkai" aria-hidden="true"></span>
                <span>国会会議録 ${fmt(archiveMapData.stats.kokkai)}</span>
              </button>
              <button type="button" class="vg-leg-btn" data-am-layer="4" aria-pressed="false">
                <span class="am-sq is-warp" aria-hidden="true"></span>
                <span>WARP ${fmt(archiveMapData.stats.warp)}</span>
              </button>
            </div>
            <div class="vg-unit tabular">1点＝1会議 · 全${fmt(archiveMapData.stats.meetings)}回</div>
          </div>
          <div class="vg-scroll">
            <canvas
              class="vg-canvas"
              data-am-canvas
              width="960"
              height="420"
              role="img"
              aria-label="${archiveMapData.minYear}年から${archiveMapData.maxYear}年までの全${fmt(archiveMapData.stats.meetings)}回の会議を、年別推移・所管別・テーマ別・出典と鮮度の4視点で組み替えて表示する見取り図。"
            ></canvas>
          </div>
        </div>
        <div class="vg-scroll-hint">← 左右にスクロールして全体を確認できます →</div>
        <div class="vg-readout" aria-live="polite">
          <div class="am-ro-badge" data-am-ro-badge>
            <span class="am-ro-dot" aria-hidden="true"></span>
            <span data-am-ro-tag>年別推移</span>
          </div>
          <div class="vg-ro-text" data-am-ro-text>
            ${archiveMapData.minYear}〜2000年の旧審議会の答申・報告は左端の「〜2000」にまとめ、2001年以降は年ごとに表示しています。各点をクリックすると会議名と詳細ページへのリンクを表示します。
          </div>
          <div class="vg-ro-actions">
            <a class="am-ro-link" data-am-primary-link href="${escHtml(archiveMapData.urls.console)}">
              <span data-am-primary-link-text>年表を見る</span>
              ${ARROW_SVG}
            </a>
            <a class="am-ro-link is-secondary" data-am-secondary-link href="${escHtml(archiveMapData.urls.console)}" style="display:none">
              <span data-am-secondary-link-text>この会議体の年表</span>
              ${ARROW_SVG}
            </a>
            <button type="button" class="am-ro-clear" data-am-ro-clear style="display:none">解除</button>
          </div>
        </div>
      </article>`
      : '';

  // Render static gallery shell (plates + quiet header + methodology disclosure)
  container.innerHTML = `
    <div class="vg-shell" id="vg-root">
      <header class="vg-header">
        <div class="vg-header-main">
          <div class="vg-title-row">
            <span class="vg-title-cube" aria-hidden="true"></span>
            <h1 class="vg-title">図解ギャラリー</h1>
            <button type="button" id="vg-layout-toggle" class="vg-layout-toggle" aria-pressed="false">すべて並べて表示</button>
          </div>
          <p class="vg-lead">
            直近の開催ペースや論点のつながりから${M.minYear}〜${M.maxYear}年の長期推移まで、${totalPlates}つの図版を切り替えて見渡せます。各図版は固有URLで共有でき、全画面表示にも対応しています。
          </p>
        </div>
        <div class="vg-shelf-wrap" id="vg-shelf-wrap" data-can-prev="false" data-can-next="true">
          <button type="button" class="vg-shelf-nav is-prev" id="vg-shelf-prev" aria-label="左の図版へスクロール" tabindex="-1">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M10 3.5L5.5 8L10 12.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="square" stroke-linejoin="miter" />
            </svg>
          </button>
          <div class="vg-gallery-shelf" id="vg-gallery-shelf" role="tablist" aria-label="図解の選択">
            ${shelfCardsHtml}
          </div>
          <button type="button" class="vg-shelf-nav is-next" id="vg-shelf-next" aria-label="右の図版へスクロール" tabindex="-1">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="square" stroke-linejoin="miter" />
            </svg>
          </button>
        </div>
      </header>

      <div id="vg-scope-banner" class="vg-scope-banner hidden" role="status" aria-live="polite"></div>

      <!-- ${pActivity.num}: Recent Policy Activity & Update Log -->
      <article class="vg-section" id="${escHtml(pActivity.plateId)}" data-vg-slug="${escHtml(pActivity.slug)}" data-vg-num="${escHtml(pActivity.num)}" aria-labelledby="vg-h-activity">
        ${renderFsBar(pActivity)}
        <div class="vg-sec-head vg-sec-head-row">
          <div class="vg-sec-head-copy">
            <div class="vg-sec-title-wrap">
              <span class="vg-sec-num tabular">${escHtml(pActivity.num)}</span>
              <h3 class="vg-sec-title" id="vg-h-activity">${escHtml(pActivity.title)}</h3>
            </div>
            <p class="vg-sec-sub">直近4週間の会議開催ペースと所管別の開催ボリュームを確認できます。サイト側の更新ログは下部に分けて掲載しています。</p>
          </div>
          <div class="vg-sec-head-tools">
            ${renderPlateActions(pActivity)}
          </div>
        </div>
        <div id="vgUpdatesRoot" class="vg-updates-host"></div>
      </article>

      <!-- ${pNetwork.num}: Recent Concept Co-occurrence & Cross-Council Network -->
      <article class="vg-section" id="${escHtml(pNetwork.plateId)}" data-vg-slug="${escHtml(pNetwork.slug)}" data-vg-num="${escHtml(pNetwork.num)}" aria-labelledby="vg-h-network">
        ${renderFsBar(pNetwork)}
        <div class="vg-sec-head vg-sec-head-row">
          <div class="vg-sec-head-copy">
            <div class="vg-sec-title-wrap">
              <span class="vg-sec-num tabular">${escHtml(pNetwork.num)}</span>
              <h3 class="vg-sec-title" id="vg-h-network">${escHtml(pNetwork.title)}</h3>
            </div>
            <p class="vg-sec-sub">直近の会議・議事録要旨で共に現れる政策語を結び、円の大きさで出現会議数、線の太さと濃淡で共起の強さを示しています。ノードは掴んで動かしたり、選択して発言要旨を確認できます。</p>
          </div>
          <div class="vg-sec-head-tools">
            <div class="am-seg" role="group" aria-label="集計期間の切替">
              <button type="button" class="am-seg-btn" data-rn-win="3m" aria-pressed="true">直近3ヶ月</button>
              <button type="button" class="am-seg-btn" data-rn-win="6m" aria-pressed="false">直近半年</button>
            </div>
            ${renderPlateActions(pNetwork)}
          </div>
        </div>
        <div class="vg-plate vg-plate-network">
          <div class="vg-legend vg-net-legend">
            <div class="vg-legend-items" role="group" aria-label="論点タイプで強調">
              <button type="button" class="vg-leg-btn" data-rn-filter="rising" aria-pressed="false"><span class="vg-orb is-rising" aria-hidden="true"></span>急上昇（対過去5年）</button>
              <button type="button" class="vg-leg-btn" data-rn-filter="bridge" aria-pressed="false"><span class="vg-orb is-bridge" aria-hidden="true"></span>所管横断ハブ</button>
              <button type="button" class="vg-leg-btn" data-rn-filter="domain" aria-pressed="false"><span class="vg-orb is-domain" aria-hidden="true"></span>領域固有</button>
            </div>
            <div class="vg-unit tabular" id="vgNetUnit"></div>
          </div>
          <div class="vg-net-grammar" aria-hidden="true">
            <span class="vg-net-key">
              <svg class="vg-net-glyph" width="32" height="12" viewBox="0 0 32 12" fill="none">
                <circle cx="4" cy="6" r="2.2" fill="currentColor" opacity="0.45" />
                <circle cx="13" cy="6" r="3.4" fill="currentColor" opacity="0.72" />
                <circle cx="25" cy="6" r="4.8" fill="currentColor" />
              </svg>
              <span>円の大きさ＝出現会議数</span>
            </span>
            <span class="vg-net-key">
              <svg class="vg-net-glyph" width="36" height="12" viewBox="0 0 36 12" fill="none">
                <line x1="1" y1="6" x2="11" y2="6" stroke="currentColor" stroke-width="1" opacity="0.28" stroke-linecap="round" />
                <line x1="14" y1="6" x2="23" y2="6" stroke="currentColor" stroke-width="2" opacity="0.58" stroke-linecap="round" />
                <line x1="26" y1="6" x2="35" y2="6" stroke="currentColor" stroke-width="3.2" opacity="0.95" stroke-linecap="round" />
              </svg>
              <span>線の太さ・濃淡＝共起の強さ</span>
            </span>
            <span class="vg-net-key vg-net-key-cloud">
              <span class="vg-net-cloud-dot"></span>
              <span>淡い領域＝6政策テーマ</span>
            </span>
          </div>
          <div class="vg-net-stage" id="vgNetStage">
            <canvas class="vg-canvas vg-net-canvas" id="vgNetCanvas" width="920" height="500" role="img" aria-label="直近の高等教育政策会議および議事録要旨から抽出した主要論点の共起ネットワーク図"></canvas>
            <div class="vg-net-hint" aria-hidden="true">
              <span class="vg-net-hint-pc">ドラッグで移動 · クリックで要旨を固定</span>
              <span class="vg-net-hint-sp">タップで詳細 · ドラッグで移動</span>
            </div>
            <div class="vg-net-controls" role="group" aria-label="ネットワークの表示倍率">
              <button type="button" class="vg-net-ctrl-btn" data-rn-zoom="out" title="縮小" aria-label="縮小">−</button>
              <button type="button" class="vg-net-ctrl-btn" data-rn-zoom="in" title="拡大" aria-label="拡大">+</button>
              <button type="button" class="vg-net-ctrl-btn is-reset" data-rn-zoom="reset" title="表示を初期位置へ戻す">全体</button>
            </div>
          </div>
        </div>
        <div class="vg-readout" aria-live="polite">
          <div class="vg-ro-badge" id="vgNetTagWrap"><span class="vg-ro-dot" aria-hidden="true"></span><span id="vgNetTag">${escHtml(pNetwork.title)}</span></div>
          <div class="vg-ro-text" id="vgNetText">気になる論点を選ぶと強く結びつく語と会議体を強調し、発言要旨と詳細リンクを表示します。</div>
          <div class="vg-ro-actions">
            <select id="vgNetTopic" aria-label="論点を選ぶ"></select>
            <button type="button" class="vg-ro-clear hidden" id="vgNetClearBtn">解除</button>
          </div>
        </div>
        <div id="vgNetEvidence" class="vg-rn-evidence"></div>
      </article>${archivePlateHtml}

      <!-- ${pMatrix.num}: Chronological Voxel Matrix -->
      <article class="vg-section" id="${escHtml(pMatrix.plateId)}" data-vg-slug="${escHtml(pMatrix.slug)}" data-vg-num="${escHtml(pMatrix.num)}" aria-labelledby="vg-h-matrix">
        ${renderFsBar(pMatrix)}
        <div class="vg-sec-head vg-sec-head-row">
          <div class="vg-sec-head-copy">
            <div class="vg-sec-title-wrap">
              <span class="vg-sec-num tabular">${escHtml(pMatrix.num)}</span>
              <h3 class="vg-sec-title" id="vg-h-matrix">${escHtml(pMatrix.title)}</h3>
            </div>
            <p class="vg-sec-sub">${data.matrixRows.length}の主要論点を平均出現年が古い順に並べています。色の濃さから、${data.years.length}年間で各論点の出現率がどう変わったかを読み取れます。</p>
          </div>
          <div class="vg-sec-head-tools">
            ${renderPlateActions(pMatrix)}
          </div>
        </div>
        <div class="vg-plate">
          <div class="vg-legend">
            <div class="vg-legend-items">
              <span class="vg-leg-static"><span class="vg-sq is-v0" aria-hidden="true"></span>〜5%</span>
              <span class="vg-leg-static"><span class="vg-sq is-v1" aria-hidden="true"></span>〜15%</span>
              <span class="vg-leg-static"><span class="vg-sq is-v3" aria-hidden="true"></span>15%超（定番・増加）</span>
              <span class="vg-leg-static"><span class="vg-sq is-v4" aria-hidden="true"></span>近年の急増（平均2021年〜）</span>
            </div>
            <div class="vg-unit tabular">1マス＝年ごとの出現割合（%）· 古い順</div>
          </div>
          <div class="vg-scroll">
            <canvas class="vg-canvas" id="vgMatrixCanvas" width="960" height="410" role="img" aria-label="${yearRange}、${data.matrixRows.length}の主要論点が会議に登場した割合の年次推移"></canvas>
          </div>
        </div>
        <div class="vg-scroll-hint">← 左右にスクロールして全体を確認できます →</div>
        <div class="vg-readout" aria-live="polite">
          <div class="vg-ro-badge" id="vgMTagWrap"><span class="vg-ro-dot" aria-hidden="true"></span><span id="vgMTag">${escHtml(pMatrix.title)}</span></div>
          <div class="vg-ro-text" id="vgMText">各マスにカーソルを合わせると該当会議数と具体例を表示し、クリックで代表会議の詳細を開けます。</div>
          <div class="vg-ro-actions" id="vgMActions">
            <button type="button" class="vg-ro-btn hidden" id="vgMOpenBtn"><span>会議詳細を見る</span>${ARROW_SVG}</button>
            <button type="button" class="vg-ro-clear hidden" id="vgMClearBtn">解除</button>
          </div>
        </div>
      </article>

      <!-- ${pScatter.num}: Quiet Architectural Vector Map -->
      <article class="vg-section" id="${escHtml(pScatter.plateId)}" data-vg-slug="${escHtml(pScatter.slug)}" data-vg-num="${escHtml(pScatter.num)}" aria-labelledby="vg-h-scatter">
        ${renderFsBar(pScatter)}
        <div class="vg-sec-head vg-sec-head-row">
          <div class="vg-sec-head-copy">
            <div class="vg-sec-title-wrap">
              <span class="vg-sec-num tabular">${escHtml(pScatter.num)}</span>
              <h3 class="vg-sec-title" id="vg-h-scatter">${escHtml(pScatter.title)}</h3>
            </div>
            <p class="vg-sec-sub">会議体名と年号を除き、議題と資料タイトルの近さだけで全${fmt(M.vectorizedMeetings)}回を2次元へ配置しています。古い記録ほど淡く、2021年以降を深緑と琥珀で示しています。</p>
          </div>
          <div class="vg-sec-head-tools">
            ${renderPlateActions(pScatter)}
          </div>
        </div>
        <div class="vg-plate">
          <div class="vg-legend">
            <div class="vg-legend-items" role="group" aria-label="年代で絞り込む">
              <button type="button" class="vg-leg-btn" data-vg-era="0" aria-pressed="false"><span class="vg-sq is-v0" aria-hidden="true"></span>2001–08</button>
              <button type="button" class="vg-leg-btn" data-vg-era="1" aria-pressed="false"><span class="vg-sq is-v1" aria-hidden="true"></span>2009–15</button>
              <button type="button" class="vg-leg-btn" data-vg-era="2" aria-pressed="false"><span class="vg-sq is-v2" aria-hidden="true"></span>2016–20</button>
              <button type="button" class="vg-leg-btn" data-vg-era="3" aria-pressed="false"><span class="vg-sq is-v3" aria-hidden="true"></span>2021–23</button>
              <button type="button" class="vg-leg-btn" data-vg-era="4" aria-pressed="false"><span class="vg-sq is-v4" aria-hidden="true"></span>${latestEra}</button>
            </div>
            <div class="vg-unit tabular">1点＝1会議 · 全${fmt(M.vectorizedMeetings)}回（内容が近いほど隣接）</div>
          </div>
          <div class="vg-scroll">
            <canvas class="vg-canvas" id="vgMapCanvas" width="960" height="440" role="img" aria-label="議題と資料タイトルの類似度に基づく全${fmt(M.vectorizedMeetings)}会議の2次元配置図"></canvas>
          </div>
        </div>
        <div class="vg-scroll-hint">← 左右にスクロールして全体を確認できます →</div>
        <div class="vg-readout" aria-live="polite">
          <div class="vg-ro-badge" id="vgPTagWrap"><span class="vg-ro-dot" aria-hidden="true"></span><span id="vgPTag">${escHtml(pScatter.title)}</span></div>
          <div class="vg-ro-text" id="vgPText">各ブロックをクリックすると同じ会議体の全回次を強調表示し、会議詳細や年表へそのまま移動できます。</div>
          <div class="vg-ro-actions">
            <button type="button" class="vg-ro-btn hidden" id="vgPOpenBtn"><span>会議詳細を見る</span>${ARROW_SVG}</button>
            <button type="button" class="vg-ro-btn is-secondary hidden" id="vgPCouncilBtn"><span>この会議体の年表</span>${ARROW_SVG}</button>
            <button type="button" class="vg-ro-clear hidden" id="vgPClearBtn">解除</button>
          </div>
        </div>
      </article>

      <!-- ${pRegister.num}: Honest Register % Timeline -->
      <article class="vg-section" id="${escHtml(pRegister.plateId)}" data-vg-slug="${escHtml(pRegister.slug)}" data-vg-num="${escHtml(pRegister.num)}" aria-labelledby="vg-h-register">
        ${renderFsBar(pRegister)}
        <div class="vg-sec-head vg-sec-head-row">
          <div class="vg-sec-head-copy">
            <div class="vg-sec-title-wrap">
              <span class="vg-sec-num tabular">${escHtml(pRegister.num)}</span>
              <h3 class="vg-sec-title" id="vg-h-register">${escHtml(pRegister.title)}</h3>
            </div>
            <p class="vg-sec-sub">「理念・制度」語彙から「データ・実装」および「AI・デジタル」語彙への移行を年ごとの実測出現率（%）で追っています。新設検討会の増加による見かけの変化と切り分けるため、常設5会議体のみへ切り替えられます。</p>
          </div>
          <div class="vg-sec-head-tools">
            ${renderPlateActions(pRegister)}
          </div>
        </div>
        <div class="vg-plate">
          <div class="vg-legend">
            <div class="vg-legend-items">
              <span class="vg-leg-static"><span class="vg-sq is-v1" aria-hidden="true"></span>理念・制度の語彙</span>
              <span class="vg-leg-static"><span class="vg-sq is-v3" aria-hidden="true"></span>データ・実装の語彙</span>
              <span class="vg-leg-static"><span class="vg-sq is-v4" aria-hidden="true"></span>AI・デジタルの語彙</span>
            </div>
            <div class="vg-legend-items" role="group" aria-label="集計対象の切替">
              <button type="button" class="vg-leg-btn" data-vg-scope="all" aria-pressed="true">全審議会 ${fmt(M.vectorizedMeetings)}回</button>
              <button type="button" class="vg-leg-btn" data-vg-scope="core" aria-pressed="false">常設5会議体のみ ${fmt(M.coreMeetings)}回</button>
            </div>
          </div>
          <div class="vg-scroll">
            <canvas class="vg-canvas" id="vgToneCanvas" width="960" height="360" role="img" aria-label="${yearRange}の理念・制度、データ・実装、AI・デジタル語彙の出現率推移"></canvas>
          </div>
        </div>
        <div class="vg-scroll-hint">← 左右にスクロールして全体を確認できます →</div>
        <div class="vg-readout" aria-live="polite">
          <div class="vg-ro-badge" id="vgTTagWrap"><span class="vg-ro-dot" aria-hidden="true"></span><span id="vgTTag">全審議会 ${fmt(M.vectorizedMeetings)}回</span></div>
          <div class="vg-ro-text" id="vgTText">2010年代前半に「理念・制度（${escHtml(data.regWords.delib)}等）」と「データ・実装（${escHtml(data.regWords.impl)}等）」が逆転し、2020年代に「AI・デジタル」が急増しています。</div>
          <div class="vg-ro-actions"></div>
        </div>
      </article>

      <!-- ${pTwins.num}: Cross-Jurisdiction Twins & Standing vs Panel/Cabinet Composition -->
      <article class="vg-section" id="${escHtml(pTwins.plateId)}" data-vg-slug="${escHtml(pTwins.slug)}" data-vg-num="${escHtml(pTwins.num)}" aria-labelledby="vg-h-twins">
        ${renderFsBar(pTwins)}
        <div class="vg-sec-head vg-sec-head-row">
          <div class="vg-sec-head-copy">
            <div class="vg-sec-title-wrap">
              <span class="vg-sec-num tabular">${escHtml(pTwins.num)}</span>
              <h3 class="vg-sec-title" id="vg-h-twins">${escHtml(pTwins.title)}</h3>
            </div>
            <p class="vg-sec-sub">所管グループが異なるにもかかわらず議論内容（文書ベクトル）が近い会議体の組み合わせと、常設5会議体・特命検討会・内閣等の時代別構成比を並べています。</p>
          </div>
          <div class="vg-sec-head-tools">
            ${renderPlateActions(pTwins)}
          </div>
        </div>
        <div class="vg-split-grid">
          <div class="vg-plate vg-subplate">
            <div class="vg-legend">
              <div class="vg-subplate-title">所管が異なるのに議論が近い会議体</div>
              <div class="vg-unit">類似度（0〜1）</div>
            </div>
            <div class="vg-twins-list" id="vgTwinsList"></div>
          </div>
          <div class="vg-plate vg-subplate">
            <div class="vg-legend">
              <div class="vg-subplate-title">収録会議の場ごとの構成比推移</div>
              <div class="vg-unit">時代別 100%積上</div>
            </div>
            <div class="vg-comp-legend">
              <span class="vg-leg-static"><span class="vg-sq is-v1" aria-hidden="true"></span>常設5会議体</span>
              <span class="vg-leg-static"><span class="vg-sq is-v3" aria-hidden="true"></span>その他常設・評価委</span>
              <span class="vg-leg-static"><span class="vg-sq is-v4" aria-hidden="true"></span>特命検討会・内閣/財務</span>
            </div>
            <canvas class="vg-canvas vg-canvas-compact" id="vgCompCanvas" width="440" height="270" role="img" aria-label="${yearRange}の常設5会議体と特命検討会・内閣の割合推移"></canvas>
          </div>
        </div>
        <div class="vg-readout">
          <div class="vg-ro-badge"><span class="vg-ro-dot" aria-hidden="true"></span><span>読み方の留意点</span></div>
          <div class="vg-ro-text">
            各会議体名をクリックするとその会議体の年表へ移動します。2021年以降の特命検討会・内閣比率の上昇には、2000年代に終了した一部検討会がWARP未収録である影響も含まれます。
          </div>
          <div class="vg-ro-actions"></div>
        </div>
      </article>

      <!-- Honest Methodological Note (Quiet Disclosure) -->
      <details class="vg-method">
        <summary class="vg-method-summary">集計対象と分析手法の詳細（対象 ${fmt(M.vectorizedMeetings)}回 / 全 ${fmt(M.totalMeetings)}回）</summary>
        <div class="vg-method-body">
          <ul>
            <li><strong>直近の論点ネットワーク（図版${escHtml(pNetwork.num)}）：</strong>直近3ヶ月／半年の収録会議（審議会・検討会・内閣・国会を含む）の議題・配付資料タイトル・整理要点・議事録ハイライトから定型メタ語と人名を除外し、上位28〜32の政策語を6政策テーマの近傍へ配置しています。円の大きさは出現会議数、線の太さと濃淡は同一会議での共起強度（Ochiai係数、上位エッジに剪定）、外周リングは複数所管を跨ぐハブ論点、琥珀色は2021〜2025年の議題・資料タイトルをベースラインとしたDirichlet事前分布付き対数オッズ比（Fightin' Words）による急上昇語を示します。</li>
            <li><strong>長期推移の対象均質化（図版${escHtml(pMatrix.num)}〜${escHtml(pTwins.num)}）：</strong>全${fmt(M.totalMeetings)}会議のうち、配付資料タイトルを持たない国会会議録（${fmt(M.dietSeparated)}回）と議題・資料が空の会議（${fmt(M.emptySeparated)}回）、および直近回次のみに付与されるAI要約文は、形式の違いが時代の違いに見えてしまうのを防ぐため長期解析対象から外しています。</li>
            <li><strong>文書ベクトル化と配置（図版${escHtml(pScatter.num)}）：</strong>${fmt(M.vectorizedMeetings)}会議の議題と公式配付資料タイトルから会議体名・開催年号・定型語を除き、${fmt(M.vocabSize)}語のTF-IDF行列を作成したうえで${M.lsaDims}次元へ圧縮（LSA）し、コサイン距離に基づく2次元写像（Exact t-SNE・15近傍保存率 ${M.tsneTrustworthiness.toFixed(3)}）と教師なしトピック分解（NMF・8群）を行っています。</li>
            <li><strong>実測検証（図版${escHtml(pMatrix.num)}・${escHtml(pRegister.num)}）：</strong>パーセントは元の議題・配付資料テキスト中に各語彙群が含まれる会議の割合を年ごとにそのまま集計した実測値です。常設5会議体は、2001年から継続している大学分科会・中教審総会・教員養成部会・大学院部会・学術分科会を指します。</li>
          </ul>
        </div>
      </details>
    </div>
  `;

  const root = document.getElementById('vg-root')!;
  const scopeBanner = document.getElementById('vg-scope-banner')!;
  const layoutToggleBtn = document.getElementById('vg-layout-toggle');
  const shelfWrap = document.getElementById('vg-shelf-wrap');
  const shelfTrack = document.getElementById('vg-gallery-shelf');
  const shelfPrevBtn = document.getElementById('vg-shelf-prev');
  const shelfNextBtn = document.getElementById('vg-shelf-next');
  const shelfCards = Array.from(root.querySelectorAll<HTMLElement>('[data-vg-plate]'));
  const plateEls = Array.from(root.querySelectorAll<HTMLElement>('.vg-section'));
  const validPlates = new Set(plateEls.map((el) => el.id));

  let thumbCtrl: BlueprintThumbController | null = null;
  if (shelfTrack) {
    thumbCtrl = mountBlueprintThumbs(shelfTrack);
  }

  function updateShelfEdges() {
    if (!shelfWrap || !shelfTrack) return;
    const maxScroll = Math.max(0, shelfTrack.scrollWidth - shelfTrack.clientWidth);
    const canPrev = shelfTrack.scrollLeft > 8;
    const canNext = shelfTrack.scrollLeft < maxScroll - 8;
    shelfWrap.setAttribute('data-can-prev', String(canPrev));
    shelfWrap.setAttribute('data-can-next', String(canNext));
  }

  let suppressCardClick = false;
  if (shelfTrack) {
    shelfTrack.addEventListener('scroll', updateShelfEdges, { passive: true });
    let dragActive = false;
    let dragStartX = 0;
    let dragStartScroll = 0;
    let dragMoved = false;

    shelfTrack.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      dragActive = true;
      dragMoved = false;
      dragStartX = e.clientX;
      dragStartScroll = shelfTrack.scrollLeft;
      shelfTrack.classList.add('is-dragging');
    });

    const onPointerMove = (e: PointerEvent) => {
      if (!dragActive) return;
      const dx = e.clientX - dragStartX;
      if (Math.abs(dx) > 6) dragMoved = true;
      if (dragMoved) {
        shelfTrack.scrollLeft = dragStartScroll - dx;
      }
    };

    const onPointerUp = () => {
      if (!dragActive) return;
      dragActive = false;
      shelfTrack.classList.remove('is-dragging');
      if (dragMoved) {
        suppressCardClick = true;
        window.setTimeout(() => {
          suppressCardClick = false;
        }, 40);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    shelfWrap?.addEventListener('vg-cleanup', () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    });
  }

  shelfPrevBtn?.addEventListener('click', () => {
    if (!shelfTrack) return;
    shelfTrack.scrollBy({ left: -Math.max(240, shelfTrack.clientWidth * 0.65), behavior: 'smooth' });
  });
  shelfNextBtn?.addEventListener('click', () => {
    if (!shelfTrack) return;
    shelfTrack.scrollBy({ left: Math.max(240, shelfTrack.clientWidth * 0.65), behavior: 'smooth' });
  });

  let showAllPlates = Boolean(initialShowAll);
  let fullscreenPlateId: string | null = null;
  let fsReturnFocusEl: HTMLElement | null = null;
  const fsInertEls = new Set<HTMLElement>();
  const FS_INERT_EXEMPT_IDS = new Set([
    'sheet-backdrop',
    'global-cmd-backdrop',
    'cmd-backdrop',
    'settings-backdrop',
    'global-hud',
    'key-hud',
  ]);

  function resolvePlateIdFromLocation(useInitialFallback = false): string {
    const fromHash = findVisualPlate(window.location.hash, shelfItems);
    if (fromHash && validPlates.has(fromHash.plateId)) return fromHash.plateId;
    const sp = new URLSearchParams(window.location.search);
    const fromParam = findVisualPlate(sp.get('plate'), shelfItems);
    if (fromParam && validPlates.has(fromParam.plateId)) return fromParam.plateId;
    const pathMatch = window.location.pathname.match(/\/visuals\/([^/]+)\/?$/);
    if (pathMatch) {
      const fromPath = findVisualPlate(pathMatch[1], shelfItems);
      if (fromPath && validPlates.has(fromPath.plateId)) return fromPath.plateId;
    }
    const histSlug =
      window.history.state && typeof window.history.state === 'object' && 'plateSlug' in window.history.state
        ? String((window.history.state as { plateSlug?: unknown }).plateSlug || '')
        : '';
    if (histSlug) {
      const fromHist = findVisualPlate(histSlug, shelfItems);
      if (fromHist && validPlates.has(fromHist.plateId)) return fromHist.plateId;
    }
    if (useInitialFallback && initialSlug) {
      const fromOpt = findVisualPlate(initialSlug, shelfItems);
      if (fromOpt && validPlates.has(fromOpt.plateId)) return fromOpt.plateId;
    }
    return shelfItems[0]?.plateId || pActivity.plateId;
  }

  let activePlateId = resolvePlateIdFromLocation(true);
  if (new URLSearchParams(window.location.search).get('all') === '1') {
    showAllPlates = true;
  }

  function getActivePlateDef(): VisualPlateDef {
    return plateById.get(activePlateId) || shelfItems[0];
  }

  function getDockState(): VisualsDockState {
    const idx = Math.max(0, shelfItems.findIndex((item) => item.plateId === activePlateId));
    const cur = shelfItems[idx] || shelfItems[0];
    return {
      index: idx,
      total: shelfItems.length,
      num: cur?.num || '01',
      slug: cur?.slug || DEFAULT_VISUAL_SLUG,
      title: cur?.title || '',
      showAll: showAllPlates,
      fullscreen: Boolean(fullscreenPlateId),
    };
  }

  function buildCanonicalPlateUrl(slug: string, includeAll = false): string {
    const base = visualPlateUrl(slug, basePath);
    const sp = new URLSearchParams(window.location.search);
    sp.delete('plate');
    sp.delete('view');
    if (includeAll) sp.set('all', '1');
    else sp.delete('all');
    const qs = sp.toString();
    return `${base}${qs ? `?${qs}` : ''}`;
  }

  function syncPlateUrl(mode: 'push' | 'replace' | 'none' = 'replace') {
    const cur = getActivePlateDef();
    if (!cur) return;
    if (syncPathMode === 'dedicated') {
      document.title = showAllPlates
        ? `図解ギャラリー（全${totalPlates}図） | あらまし`
        : `${cur.num} ${cur.title} — 図解 | あらまし`;
    }
    if (syncPathMode === 'none' || mode === 'none') return;
    if (syncPathMode === 'dedicated') {
      let targetUrl: string;
      if (showAllPlates) {
        const sp = new URLSearchParams(window.location.search);
        sp.delete('plate');
        sp.delete('view');
        sp.set('all', '1');
        const qs = sp.toString();
        targetUrl = `${basePath.endsWith('/') ? basePath : `${basePath}/`}visuals/${qs ? `?${qs}` : ''}`;
      } else {
        targetUrl = buildCanonicalPlateUrl(cur.slug, false);
      }
      const currentFull = `${window.location.pathname}${window.location.search}`;
      if (currentFull !== targetUrl) {
        if (mode === 'push') window.history.pushState({ plateSlug: cur.slug, showAll: showAllPlates }, '', targetUrl);
        else window.history.replaceState({ plateSlug: cur.slug, showAll: showAllPlates }, '', targetUrl);
      }
    } else if (syncPathMode === 'hash') {
      const targetHash = `#${cur.plateId}`;
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${targetHash}`);
      }
    }
  }

  function releaseFullscreenInert() {
    fsInertEls.forEach((el) => {
      el.inert = false;
    });
    fsInertEls.clear();
  }

  function syncFullscreenInert(activeFsEl: HTMLElement | null) {
    releaseFullscreenInert();
    if (!activeFsEl) return;
    let cur: HTMLElement | null = activeFsEl;
    while (cur && cur !== document.body) {
      const parent = cur.parentElement;
      if (!parent) break;
      for (const sib of Array.from(parent.children)) {
        if (sib === cur || !(sib instanceof HTMLElement)) continue;
        if (FS_INERT_EXEMPT_IDS.has(sib.id)) continue;
        if (sib.inert) continue;
        sib.inert = true;
        fsInertEls.add(sib);
      }
      cur = parent;
    }
  }

  function getFocusableIn(containerEl: HTMLElement): HTMLElement[] {
    const sel =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(containerEl.querySelectorAll<HTMLElement>(sel)).filter((el) => {
      if (el.closest('[inert], [aria-hidden="true"], .hidden, .vg-plate-hidden')) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  }

  function focusFullscreenControl(preferred: 'close' | 'prev' | 'next' = 'close') {
    if (!fullscreenPlateId) return;
    const fsEl = document.getElementById(fullscreenPlateId);
    if (!fsEl) return;
    const targetSel =
      preferred === 'prev'
        ? '[data-vg-fs-prev]'
        : preferred === 'next'
          ? '[data-vg-fs-next]'
          : '[data-vg-fs-close]';
    const prefEl = fsEl.querySelector<HTMLElement>(targetSel);
    const focusables = getFocusableIn(fsEl);
    const dest = (prefEl && focusables.includes(prefEl) ? prefEl : focusables[0]) || null;
    if (dest) {
      try {
        dest.focus({ preventScroll: true });
      } catch {}
    }
  }

  function syncFullscreenState() {
    const isFs = Boolean(fullscreenPlateId);
    if (isFs) document.documentElement.setAttribute('data-vg-fullscreen', 'true');
    else document.documentElement.removeAttribute('data-vg-fullscreen');
    let activeFsEl: HTMLElement | null = null;
    plateEls.forEach((el) => {
      const match = isFs && el.id === fullscreenPlateId;
      el.classList.toggle('vg-is-fullscreen', match);
      if (match) {
        activeFsEl = el;
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
      } else {
        el.removeAttribute('role');
        el.removeAttribute('aria-modal');
      }
      const btn = el.querySelector<HTMLButtonElement>('[data-vg-fs-toggle]');
      if (btn) btn.setAttribute('aria-pressed', String(match));
    });
    syncFullscreenInert(activeFsEl);
    const isNative = Boolean(document.fullscreenElement);
    root.querySelectorAll<HTMLButtonElement>('[data-vg-native-fs]').forEach((b) => {
      b.setAttribute('aria-pressed', String(isNative));
      const lbl = b.querySelector('.vg-fs-native-label');
      if (lbl) lbl.textContent = isNative ? 'モニタ全画面を終了' : 'モニタ全画面';
    });
  }

  function enterFullscreen(plateId?: string) {
    const targetId = plateId && validPlates.has(plateId) ? plateId : activePlateId;
    if (!validPlates.has(targetId)) return;
    if (!fullscreenPlateId && document.activeElement instanceof HTMLElement) {
      fsReturnFocusEl = document.activeElement;
    }
    activePlateId = targetId;
    if (showAllPlates) {
      showAllPlates = false;
    }
    fullscreenPlateId = targetId;
    applyGalleryView(false, 'replace');
    focusFullscreenControl('close');
    requestAnimationFrame(() => {
      redrawAll();
      window.setTimeout(() => redrawAll(), 60);
    });
  }

  function exitFullscreen() {
    if (!fullscreenPlateId) return;
    const prevPlateId = fullscreenPlateId;
    fullscreenPlateId = null;
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    // Clear any inline fullscreen sizing from all canvases (including hidden plates)
    root.querySelectorAll<HTMLCanvasElement>('.vg-canvas').forEach((c) => {
      if (c.style.width) c.style.width = '';
      if (c.style.height) c.style.height = '';
    });
    syncFullscreenState();
    onStateChange?.(getDockState());
    const returnEl = fsReturnFocusEl;
    fsReturnFocusEl = null;
    let restored = false;
    if (
      returnEl &&
      returnEl !== document.body &&
      returnEl.isConnected &&
      !returnEl.closest('[inert], [aria-hidden="true"], .vg-plate-hidden')
    ) {
      try {
        returnEl.focus({ preventScroll: true });
        restored = document.activeElement === returnEl;
      } catch {}
    }
    if (!restored) {
      document
        .getElementById(prevPlateId)
        ?.querySelector<HTMLElement>('[data-vg-fs-toggle]')
        ?.focus({ preventScroll: true });
    }
    requestAnimationFrame(() => {
      redrawAll();
      window.setTimeout(() => redrawAll(), 60);
    });
  }

  function toggleFullscreen(plateId?: string) {
    if (fullscreenPlateId && (!plateId || fullscreenPlateId === plateId)) {
      exitFullscreen();
    } else {
      enterFullscreen(plateId);
    }
  }

  async function copyPlateUrl(slug: string, triggerBtn: HTMLElement | null) {
    const plate = findVisualPlate(slug, shelfItems) || getActivePlateDef();
    const absUrl = new URL(visualPlateUrl(plate.slug, basePath), window.location.origin).toString();
    let ok = false;
    try {
      const copyFn = (window as Window & { __aramashiCopyText?: (t: string, el?: Element | null) => Promise<boolean> })
        .__aramashiCopyText;
      if (copyFn) {
        ok = await copyFn(absUrl, triggerBtn);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(absUrl);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (triggerBtn && ok) {
      triggerBtn.setAttribute('data-copied', 'true');
      const lbl = triggerBtn.querySelector('.vg-act-label');
      const prevTxt = lbl?.textContent || '';
      if (lbl) lbl.textContent = 'コピー済';
      window.setTimeout(() => {
        triggerBtn.removeAttribute('data-copied');
        if (lbl && prevTxt) lbl.textContent = prevTxt;
      }, 1500);
    }
    onNotify?.(ok ? `図版${plate.num}のURLをコピーしました` : absUrl);
  }

  function applyGalleryView(centerActiveCard = false, historyMode: 'push' | 'replace' | 'none' = 'none') {
    root.setAttribute('data-gallery-mode', showAllPlates ? 'all' : 'single');
    layoutToggleBtn?.setAttribute('aria-pressed', String(showAllPlates));
    if (layoutToggleBtn) {
      layoutToggleBtn.textContent = showAllPlates ? '1枚ずつ表示' : 'すべて並べて表示';
    }
    shelfCards.forEach((btn) => {
      const pid = btn.getAttribute('data-vg-plate');
      const isSelected = !showAllPlates && pid === activePlateId;
      btn.setAttribute('aria-selected', String(isSelected));
      if (isSelected && centerActiveCard && !fullscreenPlateId) {
        btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      }
    });
    plateEls.forEach((el) => {
      const visible = showAllPlates || el.id === activePlateId;
      el.classList.toggle('vg-plate-hidden', !visible);
    });
    if (fullscreenPlateId && fullscreenPlateId !== activePlateId) {
      fullscreenPlateId = activePlateId;
    }
    syncFullscreenState();
    syncPlateUrl(historyMode);
    onStateChange?.(getDockState());
    requestAnimationFrame(() => {
      updateShelfEdges();
      redrawAll();
    });
  }

  shelfCards.forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e as MouseEvent).button !== 0) return;
      e.preventDefault();
      if (suppressCardClick) return;
      const pid = card.getAttribute('data-vg-plate');
      if (!pid || !validPlates.has(pid)) return;
      activePlateId = pid;
      if (showAllPlates) {
        syncPlateUrl('replace');
        document.getElementById(pid)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        applyGalleryView(true, 'push');
      }
    });
  });

  layoutToggleBtn?.addEventListener('click', () => {
    if (fullscreenPlateId) exitFullscreen();
    showAllPlates = !showAllPlates;
    applyGalleryView(false, 'push');
  });

  // Plate header & fullscreen bar delegated clicks
  root.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;

    const copyBtn = t.closest<HTMLElement>('[data-vg-copy-url]');
    if (copyBtn) {
      const slug = copyBtn.getAttribute('data-vg-copy-url') || '';
      if (slug) void copyPlateUrl(slug, copyBtn);
      return;
    }

    const fsBtn = t.closest<HTMLElement>('[data-vg-fs-toggle]');
    if (fsBtn) {
      const pid = fsBtn.getAttribute('data-vg-fs-toggle') || undefined;
      toggleFullscreen(pid);
      return;
    }

    if (t.closest('[data-vg-fs-close]')) {
      exitFullscreen();
      return;
    }

    if (t.closest('[data-vg-fs-prev]')) {
      const curIdx = Math.max(0, shelfItems.findIndex((item) => item.plateId === activePlateId));
      const nextIdx = (curIdx - 1 + shelfItems.length) % shelfItems.length;
      activePlateId = shelfItems[nextIdx].plateId;
      fullscreenPlateId = activePlateId;
      applyGalleryView(true, 'push');
      focusFullscreenControl('prev');
      return;
    }

    if (t.closest('[data-vg-fs-next]')) {
      const curIdx = Math.max(0, shelfItems.findIndex((item) => item.plateId === activePlateId));
      const nextIdx = (curIdx + 1) % shelfItems.length;
      activePlateId = shelfItems[nextIdx].plateId;
      fullscreenPlateId = activePlateId;
      applyGalleryView(true, 'push');
      focusFullscreenControl('next');
      return;
    }

    if (t.closest('[data-vg-native-fs]')) {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else {
        document.documentElement.requestFullscreen?.().catch(() => {});
      }
    }
  });

  const onNativeFsChange = () => {
    syncFullscreenState();
    requestAnimationFrame(() => redrawAll());
  };
  document.addEventListener('fullscreenchange', onNativeFsChange);

  const onHashSelect = () => {
    const found = findVisualPlate(window.location.hash, shelfItems);
    if (found && validPlates.has(found.plateId)) {
      activePlateId = found.plateId;
      showAllPlates = false;
      applyGalleryView(true, 'none');
    }
  };
  window.addEventListener('hashchange', onHashSelect);

  const onPopState = () => {
    const sp = new URLSearchParams(window.location.search);
    const nextShowAll = sp.get('all') === '1';
    const nextGroup = sp.get('group') || 'all';
    const nextCouncil = sp.get('council') || '';
    const scopeChanged = currentScope.group !== nextGroup || currentScope.council !== nextCouncil;
    if (scopeChanged) {
      currentScope = { group: nextGroup, council: nextCouncil };
      updateScopeBanner();
    }
    activePlateId = resolvePlateIdFromLocation(false);
    if (nextShowAll && fullscreenPlateId) {
      exitFullscreen();
    }
    showAllPlates = nextShowAll;
    if (fullscreenPlateId) {
      fullscreenPlateId = activePlateId;
    }
    applyGalleryView(true, 'none');
    restorePair();
    if (scopeChanged) {
      drawMap();
    }
    if (fullscreenPlateId) {
      focusFullscreenControl('close');
    }
  };
  window.addEventListener('popstate', onPopState);

  let currentScope: VisualsGalleryScope = { group: 'all', council: '' };

  function updateScopeBanner() {
    if (currentScope.council) {
      const cIdx = councilIdToIdx.get(currentScope.council);
      const label = cIdx !== undefined ? data.councils[cIdx][1] : currentScope.council;
      scopeBanner.classList.remove('hidden', 'is-warn');
      scopeBanner.innerHTML = `
        <span><strong>${escHtml(label)}</strong> を「${escHtml(pScatter.num)} ${escHtml(pScatter.title)}」で強調表示しています。</span>
        <button type="button" class="vg-banner-btn" id="vgBannerClear">すべての所管に戻す</button>
      `;
    } else if (currentScope.group === 'diet') {
      scopeBanner.classList.remove('hidden');
      scopeBanner.classList.add('is-warn');
      scopeBanner.innerHTML = `
        <span><strong>国会会議録（${fmt(M.dietSeparated)}回）</strong>は配付資料タイトルを持たないため、長期テキスト解析図版（${escHtml(pMatrix.num)}〜${escHtml(pTwins.num)}）の対象外です（${escHtml(pActivity.num)}〜${escHtml(pArchive ? pArchive.num : pNetwork.num)}には収録）。</span>
        <span class="vg-banner-actions">
          <button type="button" class="vg-banner-btn" id="vgBannerTimeline">時系列で見る</button>
          <button type="button" class="vg-banner-btn" id="vgBannerClear">すべての所管に戻す</button>
        </span>
      `;
    } else if (currentScope.group !== 'all') {
      const g = groupById.get(currentScope.group);
      scopeBanner.classList.remove('hidden', 'is-warn');
      scopeBanner.innerHTML = `
        <span>所管「<strong>${escHtml(g?.name || currentScope.group)}</strong>」を「${escHtml(pScatter.num)} ${escHtml(pScatter.title)}」で強調表示しています。</span>
        <button type="button" class="vg-banner-btn" id="vgBannerClear">すべての所管に戻す</button>
      `;
    } else {
      scopeBanner.classList.add('hidden');
      scopeBanner.innerHTML = '';
    }
    document.getElementById('vgBannerClear')?.addEventListener('click', () => onClearScope());
    document.getElementById('vgBannerTimeline')?.addEventListener('click', () => onSwitchTimeline());
  }

  // =========================================================================
  // PLATE 02: RECENT CONCEPT CO-OCCURRENCE & CROSS-COUNCIL NETWORK
  // =========================================================================
  const netCanvas = document.getElementById('vgNetCanvas') as HTMLCanvasElement | null;
  const netUnitEl = document.getElementById('vgNetUnit');
  const netTagWrap = document.getElementById('vgNetTagWrap');
  const netTag = document.getElementById('vgNetTag');
  const netText = document.getElementById('vgNetText');
  const netClearBtn = document.getElementById('vgNetClearBtn') as HTMLButtonElement | null;
  const netEvidenceEl = document.getElementById('vgNetEvidence');

  let netWinKey: '3m' | '6m' = '3m';
  let netFilter: NetworkRoleFilter = null;
  let netHoverId: number | null = null;
  let netPinnedId: number | null = null;
  let recentNetCtrl: RecentNetworkController | null = null;

  // The canvas addresses nodes by array position. Resolve source IDs once,
  // including older snapshots where the array is ordered differently.
  const network = data.recentNetwork && {
    ...data.recentNetwork,
    windows: Object.fromEntries(Object.entries(data.recentNetwork.windows).map(([key, win]) => {
      const indices = new Map(win.nodes.map((n, index) => [n.id, index]));
      const nodes = win.nodes.map((n, id) => ({ ...n, id }));
      const edges = win.edges.flatMap(edge => {
        const s = indices.get(edge.s);
        const t = indices.get(edge.t);
        return s === undefined || t === undefined ? [] : [{ ...edge, s, t }];
      });
      return [key, { ...win, nodes, edges }];
    })),
  };

  function getNetWin(): VisualsNetworkWindow | null {
    const rn = network;
    if (!rn) return null;
    return rn.windows[netWinKey] || rn.windows['3m'] || rn.windows['6m'] || null;
  }

  const netTopic = document.getElementById('vgNetTopic') as HTMLSelectElement | null;
  netTopic?.addEventListener('change', () => {
    recentNetCtrl?.pinNode(netTopic.value === '' ? null : Number(netTopic.value));
  });

  // Store terms, not numeric IDs: the next daily build can reorder nodes.
  let restoringPair = false;
  function rememberPair(row?: HTMLElement) {
    if (restoringPair) return;
    const panel = netEvidenceEl?.querySelector<HTMLElement>('#vgNetPair:not([hidden])');
    const state = { ...history.state };
    if (panel) {
      state.networkPair = {
        period: netWinKey, first: panel.dataset.first, second: panel.dataset.second,
        meeting: row?.dataset.rnOpenMeeting, top: row?.getBoundingClientRect().top,
      };
    } else if (state.networkPair) {
      delete state.networkPair;
    } else return;
    history.replaceState(state, '');
  }

  function restorePair() {
    if (!netEvidenceEl || !recentNetCtrl || (!showAllPlates && activePlateId !== pNetwork.plateId)) return;
    const saved = history.state?.networkPair;
    if (!saved || !['3m', '6m'].includes(saved.period)) return;
    const win = network?.windows[saved.period];
    const first = win?.nodes.find(n => n.term === saved.first);
    const second = win?.nodes.find(n => n.term === saved.second);
    if (!win || !first || !second) return;
    restoringPair = true;
    try {
      recentNetCtrl.setWindow(saved.period);
      root.querySelectorAll('[data-rn-win]').forEach(b =>
        b.setAttribute('aria-pressed', String(b.getAttribute('data-rn-win') === saved.period)));
      recentNetCtrl.pinNode(first.id);
      const chip = netEvidenceEl.querySelector<HTMLButtonElement>(`[data-rn-pair="${second.id}"]`);
      if (!chip) return;
      netEvidenceEl.querySelectorAll('[data-rn-pair]').forEach(b => b.setAttribute('aria-expanded', String(b === chip)));
      showPair(win, first.id, second.id);
      const row = Array.from(netEvidenceEl.querySelectorAll<HTMLElement>('#vgNetPair [data-rn-open-meeting]'))
        .find(b => b.dataset.rnOpenMeeting === saved.meeting);
      if (row) requestAnimationFrame(() => {
        if (!row.isConnected || !row.offsetWidth) return;
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: 'center', behavior: 'instant' });
        if (!fullscreenPlateId && Number.isFinite(saved.top) && saved.top > 60 && saved.top < innerHeight - 90) {
          window.scrollBy({ top: row.getBoundingClientRect().top - saved.top, behavior: 'instant' });
        }
      });
    } finally {
      restoringPair = false;
    }
  }

  function showPair(win: VisualsNetworkWindow, first: number, second: number) {
    const panel = netEvidenceEl?.querySelector<HTMLElement>('#vgNetPair');
    const edge = win.edges.find(e => (e.s === first && e.t === second) || (e.t === first && e.s === second));
    const source = win.nodes.find(n => n.id === first);
    const target = win.nodes.find(n => n.id === second);
    if (!edge || !panel || !source || !target) return;
    const ids = [...new Set(edge.meetingIds ?? edge.sampleMeetings ?? [])];
    const complete = edge.meetingIds && ids.length === edge.co;
    const rows = ids.map(mid => {
      const label = network?.meetingLabels?.[mid];
      const [date, name, session, councilId = '', termLabel] = label ?? ['', mid, null];
      const suffix = typeof session === 'number' ? sessionText({ councilId, termLabel, sessionNumber: session }) : '';
      return `<button type="button" class="vg-rn-ev-row" data-rn-open-meeting="${escHtml(mid)}">
        <span class="tabular">${escHtml(date)}</span>
        <strong>${escHtml(name)} ${escHtml(suffix)}</strong></button>`;
    }).join('');
    const term = escHtml(target.term);
    panel.innerHTML = `
      <strong>「${escHtml(source.term)}」と「${term}」の共起 · <span class="nowrap">${edge.co}会議</span>${complete ? '' : '（代表例のみ表示）'}</strong>
      <p>${escHtml(win.startDate)} 〜 ${escHtml(win.endDate)}。同じ会議の見出し・要約・議事録の要点・前回差分・議題・資料名に両方の語が現れると1件です。原文中の共起や政策の因果関係は示しません。</p>
      <div class="vg-rn-ev-list">${rows || '会議の一覧を取得できませんでした。'}</div>
      <button type="button" class="vg-rn-chip" data-rn-pick="${second}">「${term}」を起点に見る</button>`;
    panel.hidden = false;
    panel.dataset.first = source.term;
    panel.dataset.second = target.term;
    rememberPair();
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
  }

  function updateNetReadout() {
    const win = getNetWin();
    if (!win || !netTagWrap || !netTag || !netText || !netEvidenceEl) return;

    if (netUnitEl) {
      netUnitEl.innerHTML = `${escHtml(win.startDate.replace(/-/g, '.'))}〜${escHtml(win.endDate.replace(/-/g, '.'))} · ${win.meetingCount}会議 / ${win.councilCount}会議体 <span class="nowrap">（議事録済 ${win.minutesCount}）</span>`;
    }

    const focusId = netPinnedId !== null ? netPinnedId : netHoverId;
    const focus = focusId !== null ? win.nodes.find(n => n.id === focusId) || null : null;
    const pinnedFocus = netPinnedId !== null ? win.nodes.find(n => n.id === netPinnedId) || null : null;

    if (focus) {
      const themeLabel = network?.themes?.[focus.themeIdx]?.label || '';
      const tags: string[] = [];
      if (focus.isRising) tags.push(`対過去5年 急上昇 (z=${focus.logOddsZ > 0 ? '+' : ''}${focus.logOddsZ.toFixed(1)})`);
      if (focus.isBridge) tags.push(`${focus.groups}所管横断`);
      if (focus.minutesCount > 0) tags.push(`議事録公開済 ${focus.minutesCount}件`);
      if (!pinnedFocus) tags.push('クリックで発言要旨を固定');

      netTagWrap.className = 'vg-ro-badge' + (focus.isRising ? ' is-amber' : '');
      netTag.textContent = focus.term;
      netText.innerHTML = `<strong>${focus.meetings}会議 · ${focus.councils}会議体</strong>で出現${themeLabel ? `<span class="vg-ro-sub">主領域：${escHtml(themeLabel)}${tags.length ? ` · ${escHtml(tags.join(' · '))}` : ''}</span>` : ''}`;
      netClearBtn?.classList.toggle('hidden', netPinnedId === null && netFilter === null);
    } else {
      const filterNames: Record<'rising' | 'bridge' | 'domain', string> = {
        rising: '急上昇（対過去5年）',
        bridge: '所管横断ハブ',
        domain: '領域固有',
      };
      netTagWrap.className = 'vg-ro-badge' + (netFilter === 'rising' ? ' is-amber' : '');
      netTag.textContent = netFilter ? `${win.label} · ${filterNames[netFilter]}` : `${win.label}の論点ネットワーク`;
      netText.textContent = netFilter
        ? `「${filterNames[netFilter]}」に該当する論点を強調しています。ノードを選ぶと関連会議の発言要旨と一次資料への導線を固定できます。`
        : '気になる論点を選ぶと強く結びつく語と会議体を強調し、発言要旨と詳細リンクを表示します。';
      netClearBtn?.classList.toggle('hidden', netFilter === null);
    }

    // Only expand the multi-row clickable evidence drawer when a node is PINNED (clicked/tapped).
    // Transient hover updates the readout + canvas highlights without shifting stage height.
    if (netTopic) {
      if (netTopic.dataset.window !== netWinKey) {
        netTopic.replaceChildren(new Option('論点を選ぶ', ''), ...win.nodes.map(n => new Option(n.term, String(n.id))));
        netTopic.dataset.window = netWinKey;
      }
      netTopic.value = pinnedFocus ? String(pinnedFocus.id) : '';
    }
    if (pinnedFocus) {
      // Hover notifications must not replace an open pair or its focus/scroll state.
      if (netEvidenceEl.dataset.rnMode === `pin:${netWinKey}:${pinnedFocus.id}`) return;
      const nbrs = win.edges.filter(e => e.s === pinnedFocus.id || e.t === pinnedFocus.id)
        .map(e => ({ ...e, id: e.s === pinnedFocus.id ? e.t : e.s }))
        .sort((a, b) => b.weight - a.weight || b.co - a.co);
      const nbrChips = nbrs
        .map((nb) => {
          const nNode = win.nodes.find(n => n.id === nb.id);
          if (!nNode) return '';
          return `<button type="button" class="vg-rn-chip${nNode.isRising ? ' is-rising' : ''}" data-rn-pair="${nb.id}" aria-controls="vgNetPair" aria-expanded="false">${escHtml(nNode.term)}<span class="vg-rn-chip-co tabular">${nb.co}件</span></button>`;
        })
        .join('');

      const councilChips = pinnedFocus.topCouncils
        .map(
          ([cid, cname, cnt]) =>
            `<button type="button" class="vg-rn-council" data-rn-council="${escHtml(cid)}" title="${escHtml(cname)}の年表を開く">${escHtml(cname)}<span class="tabular">${cnt}</span></button>`,
        )
        .join('');

      const evRows = pinnedFocus.evidence
        .slice(0, 3)
        .map(([mid, dt, cname, isMin, snip]) => {
          const md = dt.slice(5).replace('-', '/');
          const badgeCls = isMin ? 'is-min' : 'is-sum';
          const badgeTxt = isMin ? '議事録' : '要点';
          return `
            <button type="button" class="vg-rn-ev-row" data-rn-open-meeting="${escHtml(mid)}">
              <span class="vg-rn-ev-meta tabular">
                <span class="vg-rn-ev-kind ${badgeCls}">${badgeTxt}</span>
                <span class="vg-rn-ev-date">${escHtml(md)}</span>
                <strong class="vg-rn-ev-council">${escHtml(cname)}</strong>
              </span>
              <span class="vg-rn-ev-snip">${escHtml(snip)}</span>
            </button>
          `;
        })
        .join('');

      netEvidenceEl.innerHTML = `
        <div class="vg-rn-ev-top">
          ${
            nbrChips
              ? `<div class="vg-rn-ev-group"><span class="vg-rn-ev-k">一緒に現れた語を選んで会議を見る</span><div class="vg-rn-ev-chips">${nbrChips}</div></div>`
              : ''
          }
          ${
            councilChips
              ? `<div class="vg-rn-ev-group"><span class="vg-rn-ev-k">主な会議体</span><div class="vg-rn-ev-chips">${councilChips}</div></div>`
              : ''
          }
        </div>
        <div id="vgNetPair" tabindex="-1" hidden></div>
        ${evRows ? `<div class="vg-rn-ev-list"><span class="vg-rn-ev-k">「${escHtml(pinnedFocus.term)}」の代表例</span>${evRows}</div>` : ''}
      `;
    } else {
      const featured = win.nodes
        .filter((nd) => nd.isRising || nd.isBridge)
        .slice(0, 7);
      const quickChips = featured
        .map(
          (nd) =>
            `<button type="button" class="vg-rn-chip${nd.isRising ? ' is-rising' : ''}" data-rn-pick="${nd.id}">${escHtml(nd.term)}<span class="vg-rn-chip-co tabular">${nd.meetings}件</span></button>`,
        )
        .join('');
      const idleHtml = quickChips
        ? `<div class="vg-rn-idle-bar"><span class="vg-rn-ev-k">注目の論点から見る</span><div class="vg-rn-ev-chips">${quickChips}</div></div>`
        : '';
      if (netEvidenceEl.getAttribute('data-rn-mode') !== `idle:${netWinKey}`) {
        netEvidenceEl.innerHTML = idleHtml;
      }
    }
    netEvidenceEl.setAttribute('data-rn-mode', pinnedFocus ? `pin:${netWinKey}:${pinnedFocus.id}` : `idle:${netWinKey}`);
  }

  if (netCanvas && network) {
    recentNetCtrl = mountRecentNetwork({
      root,
      canvas: netCanvas,
      network,
      onSelectChange(st) {
        const changed = netWinKey !== st.winKey || netPinnedId !== st.pinnedId;
        netWinKey = st.winKey;
        netFilter = st.filter;
        netHoverId = st.hoverId;
        netPinnedId = st.pinnedId;
        root.querySelectorAll('[data-rn-filter]').forEach((b) =>
          b.setAttribute('aria-pressed', String(b.getAttribute('data-rn-filter') === netFilter)),
        );
        updateNetReadout();
        if (changed) rememberPair();
      },
    });
  }

  root.querySelectorAll('[data-rn-win]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const wk = btn.getAttribute('data-rn-win');
      if (wk !== '3m' && wk !== '6m') return;
      recentNetCtrl?.setWindow(wk);
      root.querySelectorAll('[data-rn-win]').forEach((b) =>
        b.setAttribute('aria-pressed', String(b.getAttribute('data-rn-win') === netWinKey)),
      );
    });
  });

  root.querySelectorAll('[data-rn-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fk = btn.getAttribute('data-rn-filter') as NetworkRoleFilter;
      const next = netFilter === fk ? null : fk;
      recentNetCtrl?.setFilter(next);
    });
  });

  root.querySelectorAll('[data-rn-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.getAttribute('data-rn-zoom');
      if (act === 'in') recentNetCtrl?.zoomBy(1.24);
      else if (act === 'out') recentNetCtrl?.zoomBy(0.8);
      else if (act === 'reset') recentNetCtrl?.resetView();
    });
  });

  netClearBtn?.addEventListener('click', () => {
    recentNetCtrl?.clearSelection();
  });

  netEvidenceEl?.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    const pair = t.closest<HTMLButtonElement>('[data-rn-pair]');
    if (pair && netPinnedId !== null) {
      const win = getNetWin();
      const expanded = pair.getAttribute('aria-expanded') === 'true';
      netEvidenceEl.querySelectorAll('[data-rn-pair]').forEach(b =>
        b.setAttribute('aria-expanded', String(!expanded && b === pair)));
      const panel = netEvidenceEl.querySelector<HTMLElement>('#vgNetPair');
      if (expanded && panel) {
        panel.hidden = true;
        rememberPair();
      } else if (win) showPair(win, netPinnedId, Number(pair.dataset.rnPair));
      return;
    }
    const pick = t.closest('[data-rn-pick]');
    if (pick) {
      const nid = Number(pick.getAttribute('data-rn-pick'));
      if (!Number.isNaN(nid)) {
        recentNetCtrl?.pinNode(nid);
        (netEvidenceEl.querySelector<HTMLElement>('[data-rn-pair]') ?? netTopic)?.focus();
      }
      return;
    }
    const councilBtn = t.closest('[data-rn-council]');
    if (councilBtn) {
      const cid = councilBtn.getAttribute('data-rn-council');
      if (cid) onJumpCouncil(cid);
      return;
    }
    const meetBtn = t.closest('[data-rn-open-meeting]');
    if (meetBtn) {
      const mid = meetBtn.getAttribute('data-rn-open-meeting');
      if (mid) {
        if (meetBtn.closest('#vgNetPair')) rememberPair(meetBtn as HTMLElement);
        (meetBtn as HTMLElement).focus({ preventScroll: true });
        onOpenMeeting(mid);
      }
    }
  });

  // =========================================================================
  // PLATE 01: CHRONOLOGICAL VOXEL MATRIX (960 x 410)
  // =========================================================================
  const matrixCanvas = document.getElementById('vgMatrixCanvas') as HTMLCanvasElement;
  const mTagWrap = document.getElementById('vgMTagWrap')!;
  const mTag = document.getElementById('vgMTag')!;
  const mText = document.getElementById('vgMText')!;
  const mOpenBtn = document.getElementById('vgMOpenBtn') as HTMLButtonElement;
  const mClearBtn = document.getElementById('vgMClearBtn') as HTMLButtonElement;

  const MW = 960;
  const MH = 410;
  const M_L = 186;
  const M_R = 944;
  const M_T = 16;
  const M_B = 376;
  const mColW = (M_R - M_L) / Math.max(1, data.years.length);
  const mRowH = (M_B - M_T) / Math.max(1, data.matrixRows.length);
  let mHover: { r: number; c: number } | null = null;
  let mPinned: { r: number; c: number } | null = null;

  function updateMatrixReadout() {
    const f = mPinned || mHover;
    if (f) {
      const row = data.matrixRows[f.r];
      const yr = data.years[f.c];
      const cnt = row.counts[f.c];
      const tot = data.yrTotals[f.c];
      const rate = row.rates[f.c];
      const sid = row.sampleIds[f.c];
      mTagWrap.className = 'vg-ro-badge' + (row.isRecent ? ' is-amber' : '');
      mTag.textContent = `${yr}年 · ${row.name}`;
      if (cnt > 0) {
        mText.innerHTML = `<strong>${cnt} / ${tot}回（${rate.toFixed(1)}%）</strong>に出現<span class="vg-ro-sub">例：${escHtml(row.samples[f.c])}</span>`;
        mOpenBtn.classList.toggle('hidden', !sid);
        mOpenBtn.dataset.meetingId = sid || '';
      } else {
        mText.innerHTML = `この年の出現はありません（全${tot}回中 0回）<span class="vg-ro-sub">対象語：${escHtml(row.kws)}</span>`;
        mOpenBtn.classList.add('hidden');
      }
      mClearBtn.classList.toggle('hidden', !mPinned);
    } else {
      mTagWrap.className = 'vg-ro-badge';
      mTag.textContent = '語彙の時代推移';
      mText.textContent = '各マスにカーソルを合わせると該当会議数と具体例を表示し、クリックで代表会議の詳細を開けます。';
      mOpenBtn.classList.add('hidden');
      mClearBtn.classList.add('hidden');
    }
  }

  function drawMatrix() {
    const ctx = setupCanvasDpr(matrixCanvas, MW, MH);
    if (!ctx) return;
    const pal = getPalette(root);
    ctx.clearRect(0, 0, MW, MH);

    ctx.save();
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    data.years.forEach((yr, ci) => {
      const x = M_L + ci * mColW;
      if (yr === M.minYear || yr % 5 === 0) {
        ctx.strokeStyle = pal.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, M_T);
        ctx.lineTo(x, M_B);
        ctx.stroke();
        ctx.fillStyle = pal.ink3;
        ctx.fillText(String(yr), x + mColW * 0.45, M_B + 18);
      } else if (yr === M.maxYear) {
        ctx.fillStyle = pal.brand;
        ctx.fillText(`'${String(yr).slice(2)}`, x + mColW * 0.55, M_B + 18);
      }
    });
    ctx.strokeStyle = pal.axis;
    ctx.beginPath();
    ctx.moveTo(M_L, M_B);
    ctx.lineTo(M_R, M_B);
    ctx.stroke();

    const active = mPinned || mHover;
    data.matrixRows.forEach((row, ri) => {
      const y = M_T + ri * mRowH;
      const isHi = active !== null && active.r === ri;
      ctx.strokeStyle = isHi ? pal.cross : pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(10, y + mRowH);
      ctx.lineTo(M_R, y + mRowH);
      ctx.stroke();

      ctx.fillStyle = row.isRecent ? pal.vx[4] : pal.vx[3];
      ctx.globalAlpha = isHi ? 1 : 0.78;
      ctx.fillRect(10, y + mRowH * 0.5 - 3, 5.5, 5.5);
      ctx.globalAlpha = 1;

      ctx.textAlign = 'left';
      ctx.font = (isHi ? '700' : '600') + ' 11.5px "Gen Interface JP", "Hiragino Sans", sans-serif';
      ctx.fillStyle = isHi ? pal.brand : pal.ink1;
      ctx.fillText(row.name, 22, y + mRowH * 0.5 + 4);

      for (let ci = 0; ci < data.years.length; ci++) {
        const rate = row.rates[ci];
        if (rate <= 0) continue;
        const cx = M_L + ci * mColW + 3;
        const cw = mColW - 6;
        const ratio = Math.min(1, rate / 38);
        const bh = Math.max(4.5, Math.round((mRowH - 8) * (0.24 + 0.76 * ratio)));
        const by = y + mRowH - 4 - bh;
        let bCol: string;
        let tCol: string;
        if (row.isRecent && rate >= 10) {
          bCol = pal.vx[4];
          tCol = pal.vxTop[4];
        } else if (rate >= 15) {
          bCol = pal.vx[3];
          tCol = pal.vxTop[3];
        } else if (rate >= 6) {
          bCol = pal.vx[1];
          tCol = pal.vxTop[1];
        } else {
          bCol = pal.vx[0];
          tCol = pal.vxTop[0];
        }
        const alpha = active ? (active.r === ri || active.c === ci ? 1 : 0.34) : 0.96;
        drawVoxelRect(ctx, cx, by, cw, bh, bCol, tCol, alpha);
      }
    });

    if (active) {
      const rx = M_L + active.c * mColW;
      const ry = M_T + active.r * mRowH;
      ctx.globalAlpha = 1;
      ctx.strokeStyle = pal.cross;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(rx + mColW * 0.5, M_T);
      ctx.lineTo(rx + mColW * 0.5, M_B);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = data.matrixRows[active.r].isRecent ? pal.signal : pal.brand;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(rx + 1, ry + 1, mColW - 2, mRowH - 2);
    }
    ctx.restore();
  }

  function matrixCellFromEvent(e: MouseEvent): { r: number; c: number } | null {
    const rect = matrixCanvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * MW;
    const my = ((e.clientY - rect.top) / rect.height) * MH;
    if (mx < M_L || mx > M_R || my < M_T || my > M_B) return null;
    const c = Math.min(data.years.length - 1, Math.max(0, Math.floor((mx - M_L) / mColW)));
    const r = Math.min(data.matrixRows.length - 1, Math.max(0, Math.floor((my - M_T) / mRowH)));
    return { r, c };
  }

  matrixCanvas.addEventListener('mousemove', (e) => {
    const cell = matrixCellFromEvent(e);
    if (cell?.r !== mHover?.r || cell?.c !== mHover?.c) {
      mHover = cell;
      updateMatrixReadout();
      drawMatrix();
    }
  });
  matrixCanvas.addEventListener('mouseleave', () => {
    if (mHover) {
      mHover = null;
      updateMatrixReadout();
      drawMatrix();
    }
  });
  matrixCanvas.addEventListener('click', (e) => {
    const cell = matrixCellFromEvent(e);
    if (cell && (!mPinned || mPinned.r !== cell.r || mPinned.c !== cell.c)) {
      mPinned = cell;
    } else {
      mPinned = null;
    }
    updateMatrixReadout();
    drawMatrix();
  });
  mOpenBtn.addEventListener('click', () => {
    const mid = mOpenBtn.dataset.meetingId;
    if (mid) onOpenMeeting(mid);
  });
  mClearBtn.addEventListener('click', () => {
    mPinned = null;
    updateMatrixReadout();
    drawMatrix();
  });

  // =========================================================================
  // PLATE 02: QUIET ARCHITECTURAL VECTOR MAP (960 x 440)
  // =========================================================================
  const mapCanvas = document.getElementById('vgMapCanvas') as HTMLCanvasElement;
  const pTagWrap = document.getElementById('vgPTagWrap')!;
  const pTag = document.getElementById('vgPTag')!;
  const pText = document.getElementById('vgPText')!;
  const pOpenBtn = document.getElementById('vgPOpenBtn') as HTMLButtonElement;
  const pCouncilBtn = document.getElementById('vgPCouncilBtn') as HTMLButtonElement;
  const pClearBtn = document.getElementById('vgPClearBtn') as HTMLButtonElement;

  const PW = 960;
  const PH = 440;
  const P_L = 32;
  const P_R = PW - 32;
  const P_T = 24;
  const P_B = PH - 24;
  const toX = (nx: number) => P_L + ((nx + 1.05) / 2.1) * (P_R - P_L);
  const toY = (ny: number) => P_T + ((1.05 - ny) / 2.1) * (P_B - P_T);

  interface MapPoint {
    idx: number;
    x: number;
    y: number;
    year: number;
    era: number;
    topic: number;
    cIdx: number;
    councilId: string;
    council: string;
    groupIdx: number;
    id: string;
    date: string;
    headline: string;
    kws: string;
  }

  const mapPoints: MapPoint[] = data.points.map((p, idx) => ({
    idx,
    x: toX(p[0]),
    y: toY(p[1]),
    year: p[2],
    era: p[3],
    topic: p[4],
    cIdx: p[5],
    councilId: data.councils[p[5]][0],
    council: data.councils[p[5]][1],
    groupIdx: p[6],
    id: p[7],
    date: p[8],
    headline: p[9],
    kws: p[10],
  }));

  let activeEraFilter: number | null = null;
  let mapHover: MapPoint | null = null;
  let mapPinned: MapPoint | null = null;

  function matchesScope(it: MapPoint): boolean {
    if (currentScope.council) return it.councilId === currentScope.council;
    if (currentScope.group !== 'all' && currentScope.group !== 'diet') {
      const g = groupById.get(currentScope.group);
      return g ? it.groupIdx === g.idx : true;
    }
    return true;
  }

  function updateMapReadout() {
    const f = mapPinned || mapHover;
    if (f) {
      const sameCnt = mapPoints.filter((x) => x.cIdx === f.cIdx).length;
      const hint = mapPinned ? ` · 同会議体 ${fmt(sameCnt)}回を固定中` : ' · クリックで詳細ボタンを固定';
      pTagWrap.className = 'vg-ro-badge' + (f.era === 4 ? ' is-amber' : '');
      pTag.textContent = f.date.replace(/-/g, '.');
      pText.innerHTML = `<strong>${escHtml(f.council)}</strong>　${escHtml(f.headline)}<span class="vg-ro-sub">（特徴語：${escHtml(f.kws)}${hint}）</span>`;
      pOpenBtn.classList.remove('hidden');
      pOpenBtn.dataset.meetingId = f.id;
      pCouncilBtn.classList.remove('hidden');
      pCouncilBtn.dataset.councilId = f.councilId;
      pClearBtn.classList.toggle('hidden', !mapPinned);
    } else {
      const eraNames = ['2001–08年', '2009–15年', '2016–20年', '2021–23年', `${latestEra}年`];
      pTagWrap.className = 'vg-ro-badge' + (activeEraFilter === 4 ? ' is-amber' : '');
      pTag.textContent = activeEraFilter !== null ? eraNames[activeEraFilter] : '議論の配置図';
      pText.textContent =
        activeEraFilter !== null
          ? `${eraNames[activeEraFilter]}の会議ブロックを強調表示しています。各点をクリックすると詳細シートや会議体別年表へ移動できます。`
          : '各ブロックをクリックすると同じ会議体の全回次を強調表示し、会議詳細や年表へそのまま移動できます。';
      pOpenBtn.classList.add('hidden');
      pCouncilBtn.classList.add('hidden');
      pClearBtn.classList.toggle('hidden', activeEraFilter === null);
    }
  }

  function drawMap() {
    const ctx = setupCanvasDpr(mapCanvas, PW, PH);
    if (!ctx) return;
    const pal = getPalette(root);
    ctx.clearRect(0, 0, PW, PH);

    ctx.save();
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PW / 2, P_T);
    ctx.lineTo(PW / 2, P_B);
    ctx.moveTo(P_L, PH / 2);
    ctx.lineTo(P_R, PH / 2);
    ctx.stroke();

    // Quiet dashed blueprint cluster frames
    data.clusters.forEach((cl) => {
      const x0 = toX(cl.x0) - 10;
      const x1 = toX(cl.x1) + 10;
      const y0 = toY(cl.y1) - 10;
      const y1 = toY(cl.y0) + 10;
      ctx.strokeStyle = cl.isEmerging ? pal.signal : pal.grid;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(x0, y0, Math.max(28, x1 - x0), Math.max(28, y1 - y0));
    });
    ctx.setLineDash([]);
    ctx.restore();

    const focus = mapPinned || mapHover;
    const focusC = focus ? focus.cIdx : -1;
    const hasScopeFilter =
      Boolean(currentScope.council) || (currentScope.group !== 'all' && currentScope.group !== 'diet');
    const dot = 4.4;

    for (let i = 0; i < mapPoints.length; i++) {
      const it = mapPoints[i];
      let alpha = 0.94;
      if (focusC !== -1) {
        alpha = it.cIdx === focusC ? 1 : 0.14;
      } else {
        const eraOk = activeEraFilter === null || it.era === activeEraFilter;
        const scopeOk = !hasScopeFilter || matchesScope(it);
        if (!eraOk || !scopeOk) alpha = 0.11;
      }
      drawVoxelRect(ctx, it.x - dot / 2, it.y - dot / 2, dot, dot, pal.vx[it.era], pal.vxTop[it.era], alpha);
    }
    ctx.globalAlpha = 1;

    // Quiet cluster labels with gentle anti-overlap nudges
    const nameOffsets: Record<string, [number, number]> = {
      '科学技術・CSTI・財政': [16, 24],
      '国立大法人・中期目標': [0, -18],
      '共同研究拠点・基盤': [-8, 28],
      '学術研究・科研費・人社': [20, -24],
      '教員養成・教職・教師': [-12, -16],
      '国際卓越大・AI×科学': [22, 14],
      '認証評価・設置基準': [0, -24],
      '大学院・大学改革・入試': [12, 26],
    };

    if (!focus) {
      ctx.save();
      ctx.font = '600 11px "Gen Interface JP", "Hiragino Sans", sans-serif';
      data.clusters.forEach((cl) => {
        const [ox, oy] = nameOffsets[cl.name] || [0, -14];
        const lx = Math.max(82, Math.min(PW - 82, toX(cl.mx) + ox));
        const ly = Math.max(24, Math.min(PH - 18, toY(cl.my) + oy));
        const tw = ctx.measureText(cl.name).width + 14;
        ctx.fillStyle = pal.tagBg;
        ctx.fillRect(lx - tw / 2, ly - 9, tw, 18);
        ctx.strokeStyle = cl.isEmerging ? pal.signal : pal.tagBorder;
        ctx.lineWidth = 1;
        ctx.strokeRect(lx - tw / 2, ly - 9, tw, 18);
        ctx.fillStyle = cl.isEmerging ? pal.signal : pal.ink1;
        ctx.textAlign = 'center';
        ctx.fillText(cl.name, lx, ly + 4);
      });
      ctx.restore();
    }

    if (focus) {
      ctx.save();
      ctx.strokeStyle = pal.cross;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(focus.x, P_T);
      ctx.lineTo(focus.x, P_B);
      ctx.moveTo(P_L, focus.y);
      ctx.lineTo(P_R, focus.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = focus.era === 4 ? pal.signal : pal.brand;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(focus.x - 5, focus.y - 5, 10, 10);
      ctx.restore();
    }
  }

  function findNearestPoint(mx: number, my: number): MapPoint | null {
    let best: MapPoint | null = null;
    let bestD2 = 120;
    for (let i = 0; i < mapPoints.length; i++) {
      const it = mapPoints[i];
      if (activeEraFilter !== null && it.era !== activeEraFilter) continue;
      const dx = it.x - mx;
      const dy = it.y - my;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = it;
      }
    }
    return best;
  }

  mapCanvas.addEventListener('mousemove', (e) => {
    const rect = mapCanvas.getBoundingClientRect();
    const n = findNearestPoint(((e.clientX - rect.left) / rect.width) * PW, ((e.clientY - rect.top) / rect.height) * PH);
    if (n !== mapHover) {
      mapHover = n;
      updateMapReadout();
      drawMap();
    }
  });
  mapCanvas.addEventListener('mouseleave', () => {
    if (mapHover) {
      mapHover = null;
      updateMapReadout();
      drawMap();
    }
  });
  mapCanvas.addEventListener('click', (e) => {
    const rect = mapCanvas.getBoundingClientRect();
    const n = findNearestPoint(((e.clientX - rect.left) / rect.width) * PW, ((e.clientY - rect.top) / rect.height) * PH);
    mapPinned = n && mapPinned !== n ? n : null;
    updateMapReadout();
    drawMap();
  });

  root.querySelectorAll('[data-vg-era]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.getAttribute('data-vg-era'));
      activeEraFilter = activeEraFilter === val ? null : val;
      mapPinned = null;
      root.querySelectorAll('[data-vg-era]').forEach((b) =>
        b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-vg-era')) === activeEraFilter)),
      );
      updateMapReadout();
      drawMap();
    });
  });

  pOpenBtn.addEventListener('click', () => {
    const mid = pOpenBtn.dataset.meetingId;
    if (mid) onOpenMeeting(mid);
  });
  pCouncilBtn.addEventListener('click', () => {
    const cid = pCouncilBtn.dataset.councilId;
    if (cid) onJumpCouncil(cid);
  });
  pClearBtn.addEventListener('click', () => {
    mapPinned = null;
    activeEraFilter = null;
    root.querySelectorAll('[data-vg-era]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    updateMapReadout();
    drawMap();
  });

  // =========================================================================
  // PLATE 03: HONEST REGISTER % TIMELINE (960 x 360)
  // =========================================================================
  const toneCanvas = document.getElementById('vgToneCanvas') as HTMLCanvasElement;
  const tTagWrap = document.getElementById('vgTTagWrap')!;
  const tTag = document.getElementById('vgTTag')!;
  const tText = document.getElementById('vgTText')!;

  const TW = 960;
  const TH = 360;
  const T_L = 48;
  const T_R = TW - 134;
  const T_T = 22;
  const T_B = 324;
  let toneScope: 'all' | 'core' = 'all';
  let toneHoverIdx: number | null = null;

  function updateToneReadout() {
    if (toneHoverIdx !== null) {
      const d = data.yearlyReg[toneHoverIdx];
      const vals = d[toneScope];
      const n = toneScope === 'all' ? d.n : d.cn;
      tTagWrap.className = 'vg-ro-badge' + (d.y >= 2021 ? ' is-amber' : '');
      tTag.textContent = `${d.y}年（${n}回）`;
      tText.innerHTML = `理念・制度 <strong>${vals[0].toFixed(1)}%</strong> ／ データ・実装 <strong>${vals[1].toFixed(1)}%</strong> ／ AI・デジタル <strong>${vals[2].toFixed(1)}%</strong>`;
    } else {
      tTagWrap.className = 'vg-ro-badge';
      tTag.textContent = toneScope === 'all' ? `全審議会 ${fmt(M.vectorizedMeetings)}回` : `常設5会議体 ${fmt(M.coreMeetings)}回`;
      tText.textContent = `2010年代前半に「理念・制度（${data.regWords.delib}等）」と「データ・実装（${data.regWords.impl}等）」の割合が逆転し、2020年代に「AI・デジタル」が急増しています。`;
    }
  }

  function drawTone() {
    const ctx = setupCanvasDpr(toneCanvas, TW, TH);
    if (!ctx) return;
    const pal = getPalette(root);
    ctx.clearRect(0, 0, TW, TH);

    const rows = data.yearlyReg;
    const maxPct = 90;
    const sx = (i: number) => T_L + (i / Math.max(1, rows.length - 1)) * (T_R - T_L);
    const sy = (p: number) => T_B - (p / maxPct) * (T_B - T_T);

    ctx.save();
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    [0, 20, 40, 60, 80].forEach((p) => {
      const y = sy(p);
      ctx.strokeStyle = p === 0 ? pal.axis : pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(T_L, y);
      ctx.lineTo(T_R, y);
      ctx.stroke();
      ctx.fillStyle = pal.ink3;
      ctx.fillText(`${p}%`, T_L - 8, y + 3.5);
    });

    ctx.textAlign = 'center';
    rows.forEach((d, i) => {
      const x = sx(i);
      if (d.y === M.minYear || d.y % 5 === 0) {
        ctx.strokeStyle = pal.grid;
        ctx.beginPath();
        ctx.moveTo(x, T_T);
        ctx.lineTo(x, T_B);
        ctx.stroke();
        ctx.fillStyle = pal.ink3;
        ctx.fillText(String(d.y), d.y === 2025 ? x - 6 : x, T_B + 18);
      } else if (d.y === M.maxYear) {
        ctx.fillStyle = pal.brand;
        ctx.fillText(`'${String(d.y).slice(2)}`, x + 6, T_B + 18);
      }
    });

    const series: { idx: 0 | 1 | 2; body: string; top: string; dash: number[]; width: number }[] = [
      { idx: 0, body: pal.vx[1], top: pal.vxTop[1], dash: [4, 3], width: 1.8 },
      { idx: 1, body: pal.vx[3], top: pal.vxTop[3], dash: [], width: 2.3 },
      { idx: 2, body: pal.vx[4], top: pal.vxTop[4], dash: [], width: 2.0 },
    ];

    series.forEach((sr) => {
      ctx.strokeStyle = sr.body;
      ctx.lineWidth = sr.width;
      ctx.setLineDash(sr.dash);
      ctx.beginPath();
      rows.forEach((d, i) => {
        const x = sx(i);
        const y = sy(d[toneScope][sr.idx]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      rows.forEach((d, i) => {
        const x = sx(i);
        const y = sy(d[toneScope][sr.idx]);
        const sz = toneHoverIdx === i ? 7.5 : 5.2;
        drawVoxelRect(ctx, x - sz / 2, y - sz / 2, sz, sz, sr.body, sr.top, 1);
      });
    });

    const last = rows[rows.length - 1][toneScope];
    const endLabels = [
      { y: sy(last[1]), txt: `データ・実装 ${last[1].toFixed(1)}%`, col: pal.vx[3] },
      { y: sy(last[2]), txt: `AI・デジタル ${last[2].toFixed(1)}%`, col: pal.vx[4] },
      { y: sy(last[0]), txt: `理念・制度 ${last[0].toFixed(1)}%`, col: pal.vx[1] },
    ].sort((a, b) => a.y - b.y);
    for (let k = 1; k < endLabels.length; k++) {
      if (endLabels[k].y - endLabels[k - 1].y < 18) {
        endLabels[k].y = endLabels[k - 1].y + 18;
      }
    }
    ctx.font = '700 11px "Gen Interface JP", "Hiragino Sans", sans-serif';
    ctx.textAlign = 'left';
    endLabels.forEach((lb) => {
      ctx.fillStyle = lb.col;
      ctx.fillText(lb.txt, T_R + 12, Math.min(T_B, lb.y + 4));
    });

    if (toneHoverIdx !== null) {
      const x = sx(toneHoverIdx);
      ctx.strokeStyle = pal.cross;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(x, T_T);
      ctx.lineTo(x, T_B);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  toneCanvas.addEventListener('mousemove', (e) => {
    const rect = toneCanvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * TW;
    if (mx >= T_L - 10 && mx <= T_R + 10) {
      const idx = Math.round(((mx - T_L) / (T_R - T_L)) * (data.yearlyReg.length - 1));
      const clamped = Math.min(data.yearlyReg.length - 1, Math.max(0, idx));
      if (toneHoverIdx !== clamped) {
        toneHoverIdx = clamped;
        updateToneReadout();
        drawTone();
      }
    }
  });
  toneCanvas.addEventListener('mouseleave', () => {
    if (toneHoverIdx !== null) {
      toneHoverIdx = null;
      updateToneReadout();
      drawTone();
    }
  });

  root.querySelectorAll('[data-vg-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      toneScope = (btn.getAttribute('data-vg-scope') as 'all' | 'core') || 'all';
      root.querySelectorAll('[data-vg-scope]').forEach((b) =>
        b.setAttribute('aria-pressed', String(b.getAttribute('data-vg-scope') === toneScope)),
      );
      updateToneReadout();
      drawTone();
    });
  });

  // =========================================================================
  // PLATE 04: CROSS-JURISDICTION TWINS & ERA COMPOSITION
  // =========================================================================
  const twinsList = document.getElementById('vgTwinsList')!;
  twinsList.innerHTML = data.twins
    .slice(0, 8)
    .map((tw) => {
      const cells = Math.max(1, Math.round(tw.sim * 10));
      let meter = '';
      for (let i = 0; i < 10; i++) {
        meter += `<span class="vg-meter-cell${i < cells ? ' is-on' : ''}" aria-hidden="true"></span>`;
      }
      return `
        <div class="vg-twin-row">
          <button type="button" class="vg-twin-btn" data-vg-council="${escHtml(tw.c1Id)}" title="${escHtml(tw.c1)}の年表を見る">
            <span class="vg-twin-g">${escHtml(tw.g1)}</span>
            <span class="vg-twin-c">${escHtml(tw.c1)}</span>
          </button>
          <span class="vg-twin-sep" aria-hidden="true">⇄</span>
          <button type="button" class="vg-twin-btn" data-vg-council="${escHtml(tw.c2Id)}" title="${escHtml(tw.c2)}の年表を見る">
            <span class="vg-twin-g">${escHtml(tw.g2)}</span>
            <span class="vg-twin-c">${escHtml(tw.c2)}</span>
          </button>
          <div class="vg-twin-score tabular">
            <span class="vg-meter">${meter}</span>
            <span class="mono vg-twin-num">${tw.sim.toFixed(2)}</span>
          </div>
        </div>
      `;
    })
    .join('');

  twinsList.querySelectorAll('[data-vg-council]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.getAttribute('data-vg-council');
      if (cid) onJumpCouncil(cid);
    });
  });

  const compCanvas = document.getElementById('vgCompCanvas') as HTMLCanvasElement;
  const CW = 440;
  const CH = 270;

  function drawComp() {
    const ctx = setupCanvasDpr(compCanvas, CW, CH);
    if (!ctx) return;
    const pal = getPalette(root);
    ctx.clearRect(0, 0, CW, CH);

    const CL = 36;
    const CR = CW - 12;
    const CT = 14;
    const CB = CH - 28;
    const es = data.eraComposition;
    const slotW = (CR - CL) / Math.max(1, es.length);
    const barW = Math.min(44, slotW * 0.62);
    const ROWS = 20;
    const rh = (CB - CT) / ROWS;

    ctx.save();
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    [0, 50, 100].forEach((p) => {
      const y = CB - (p / 100) * (CB - CT);
      ctx.strokeStyle = p === 0 ? pal.axis : pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(CL, y);
      ctx.lineTo(CR, y);
      ctx.stroke();
      ctx.fillStyle = pal.ink3;
      ctx.fillText(`${p}%`, CL - 6, y + 3.5);
    });

    es.forEach((e, i) => {
      const x = CL + i * slotW + (slotW - barW) * 0.5;
      const coreRows = Math.round((e.corePct / 100) * ROWS);
      const panelRows = Math.round((e.panelCabinetPct / 100) * ROWS);
      const otherRows = Math.max(0, ROWS - coreRows - panelRows);

      for (let r = 0; r < ROWS; r++) {
        const y = CB - (r + 1) * rh + 0.8;
        const ch = Math.max(2, rh - 1.5);
        let body: string;
        let top: string;
        if (r < coreRows) {
          body = pal.vx[1];
          top = pal.vxTop[1];
        } else if (r < coreRows + otherRows) {
          body = pal.vx[3];
          top = pal.vxTop[3];
        } else {
          body = pal.vx[4];
          top = pal.vxTop[4];
        }
        drawVoxelRect(ctx, x, y, barW, ch, body, top, 0.96);
      }

      const drawPill = (txt: string, bx: number, by: number, fg: string) => {
        ctx.globalAlpha = 1;
        ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(txt).width + 6;
        ctx.fillStyle = pal.tagBg;
        ctx.fillRect(bx - tw / 2, by - 9, tw, 12);
        ctx.fillStyle = fg;
        ctx.textAlign = 'center';
        ctx.fillText(txt, bx, by);
      };

      if (e.panelCabinetPct >= 8) {
        drawPill(`${Math.round(e.panelCabinetPct)}%`, x + barW / 2, CT + 13, pal.signal);
      }
      drawPill(`${Math.round(e.corePct)}%`, x + barW / 2, CB - 4, pal.ink1);

      ctx.globalAlpha = 1;
      ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = i >= 4 ? pal.brand : pal.ink3;
      ctx.fillText(e.label, x + barW / 2, CH - 8);
    });
    ctx.restore();
  }

  function renderUpdatesPlate() {
    const host = document.getElementById('vgUpdatesRoot');
    const U = data.updates;
    if (!host || !U) return;

    const collectedShort = (() => {
      const m = (U.collectedAt || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
      return m ? `${m[1]}.${m[2]}.${m[3]} ${m[4]}:${m[5]}` : U.collectedAt || '—';
    })();
    const weeks = U.weekly4 || [];
    const sum4wMeetings = weeks.reduce((a, w) => a + w.meetingCount, 0);
    const maxWeekly = Math.max(1, ...weeks.map((w) => w.meetingCount));
    const rangeLabel =
      weeks.length > 0
        ? `${weeks[0].start.slice(5).replace('-', '/')}〜${weeks[weeks.length - 1].end.slice(5).replace('-', '/')}`
        : '';

    const weeksHtml = weeks
      .map((w, idx) => {
        const pct = w.meetingCount > 0 ? Math.max(8, Math.round((w.meetingCount / maxWeekly) * 100)) : 0;
        return `
          <button
            type="button"
            class="vg-u-week-row"
            data-vg-uweek="${idx}"
            aria-label="${escHtml(w.label)} 開催 ${w.meetingCount}件"
          >
            <span class="vg-u-week-label tabular">${escHtml(w.label)}</span>
            <span class="vg-u-week-track">
              ${pct > 0 ? `<span class="vg-u-week-fill" style="width:${pct}%;"></span>` : ''}
            </span>
            <span class="vg-u-week-val tabular">${w.meetingCount}件</span>
          </button>
        `;
      })
      .join('');

    const maxGroupTotal = Math.max(1, ...U.groupCoverage.map((g) => g.total));
    const groupsHtml = U.groupCoverage
      .map(
        (g) => `
        <div class="vg-u-cov-item">
          <div class="vg-u-cov-head">
            <span class="vg-u-cov-name">${escHtml(g.name)}</span>
            <span class="vg-u-cov-num tabular">${g.total}回</span>
          </div>
          <div class="vg-u-cov-track">
            <div class="vg-u-cov-fill" style="width:${Math.round((g.total / maxGroupTotal) * 100)}%;"></div>
          </div>
        </div>
      `
      )
      .join('');

    const logsHtml = U.days
      .slice(0, 5)
      .map((day) => {
        const md = `${Number(day.date.slice(5, 7))}月${Number(day.date.slice(8, 10))}日`;
        const itemsHtml = day.items
          .map(
            (it) => `
            <button type="button" class="vg-u-log-row" data-vg-open-meeting="${escHtml(it.id)}">
              <span class="vg-u-log-council">${escHtml(it.councilName)}</span>
              <span class="vg-u-log-date tabular">${escHtml(it.date.slice(5).replace('-', '/'))}開催</span>
              <span class="vg-u-log-headline">${escHtml(it.headline)}</span>
            </button>
          `
          )
          .join('');
        return `
          <div class="vg-u-log-day">
            <div class="vg-u-log-day-head tabular">
              <span>${escHtml(md)}</span>
              <span class="vg-u-log-day-count">+${day.count}件</span>
            </div>
            <div class="vg-u-log-list">${itemsHtml}</div>
          </div>
        `;
      })
      .join('');

    host.innerHTML = `
      <div class="vg-u-kpis tabular">
        <div class="vg-u-kpi">
          <div class="vg-u-kpi-label">最終自動巡回</div>
          <div class="vg-u-kpi-val"><span class="updates-status-dot" aria-hidden="true"></span>${escHtml(collectedShort)}</div>
          <div class="vg-u-kpi-sub">毎日 02:17 頃に自動確認</div>
        </div>
        <div class="vg-u-kpi">
          <div class="vg-u-kpi-label">直近4週の開催会議</div>
          <div class="vg-u-kpi-val">${fmt(sum4wMeetings)} <span class="vg-u-kpi-denom">回</span></div>
          <div class="vg-u-kpi-sub">${escHtml(rangeLabel)} の収録会議</div>
        </div>
        <div class="vg-u-kpi">
          <div class="vg-u-kpi-label">${escHtml(U.coverage.year)}年の開催会議</div>
          <div class="vg-u-kpi-val">${fmt(U.coverage.total)} <span class="vg-u-kpi-denom">回</span></div>
          <div class="vg-u-kpi-sub">2001年〜 全 ${fmt(U.totalMeetings)}回を収録</div>
        </div>
      </div>

      <div class="vg-split-grid">
        <div class="vg-plate vg-subplate">
          <div class="vg-legend">
            <div class="vg-subplate-title">週別の会議開催ペース（直近4週）</div>
            <div class="vg-unit tabular">週を選ぶと開催会議を表示</div>
          </div>
          <div class="vg-u-weeks" id="vgUpdatesWeeks">${weeksHtml}</div>
          <div class="vg-u-day-detail" id="vgUpdatesDayDetail" aria-live="polite">
            週を選ぶと、その週に開催された会議を表示します。
          </div>
        </div>

        <div class="vg-plate vg-subplate">
          <div class="vg-legend">
            <div class="vg-subplate-title">所管別の${escHtml(U.coverage.year)}年 開催ボリューム</div>
            <div class="vg-unit">開催回数</div>
          </div>
          <div class="vg-u-cov-list">${groupsHtml}</div>
        </div>
      </div>

      ${
        logsHtml
          ? `<div class="vg-plate vg-u-log-plate">
              <div class="vg-legend">
                <div class="vg-subplate-title">サイト更新ログ（直近の解説追加）</div>
                <div class="vg-unit">処理日ごとに記録（過去会議への遡及追加を含む）· クリックで詳細</div>
              </div>
              <div class="vg-u-logs">${logsHtml}</div>
            </div>`
          : ''
      }
    `;

    const detailEl = document.getElementById('vgUpdatesDayDetail');
    function showWeekDetail(idx: number) {
      if (!detailEl || !host || !weeks[idx]) return;
      const w = weeks[idx];
      host.querySelectorAll('.vg-u-week-row').forEach((el, i) => {
        el.setAttribute('data-active', String(i === idx));
      });
      const rows = w.meetings.map((s) => {
        const md = s.date.slice(5).replace('-', '/');
        return `
          <button type="button" class="vg-u-sample-chip is-hold" data-vg-open-meeting="${escHtml(s.id)}">
            <span class="vg-u-chip-date tabular">${escHtml(md)}</span>
            <strong>${escHtml(s.council)}</strong>
            <span class="vg-u-chip-head">${escHtml(s.headline)}</span>
          </button>
        `;
      });
      detailEl.innerHTML = `
        <div class="vg-u-detail-head tabular">
          <strong>${escHtml(w.label)} の開催</strong>
          <span>${w.meetingCount}件</span>
        </div>
        ${
          rows.length
            ? `<div class="vg-u-sample-list">${rows.join('')}</div>`
            : `<div class="vg-u-detail-empty">この週に開催された収録会議はありません。</div>`
        }
      `;
    }

    // Default select the most recent week with held meetings
    let defaultIdx = Math.max(0, weeks.length - 1);
    for (let i = weeks.length - 1; i >= 0; i--) {
      if (weeks[i].meetingCount > 0) {
        defaultIdx = i;
        break;
      }
    }
    if (weeks.length > 0) showWeekDetail(defaultIdx);

    host.addEventListener('click', (e) => {
      const t = e.target instanceof Element ? e.target : null;
      const row = t?.closest('[data-vg-uweek]');
      if (row) {
        const idx = Number(row.getAttribute('data-vg-uweek'));
        if (!Number.isNaN(idx)) showWeekDetail(idx);
        return;
      }
      const openBtn = t?.closest('[data-vg-open-meeting]');
      if (openBtn) {
        const id = openBtn.getAttribute('data-vg-open-meeting');
        if (id) onOpenMeeting(id);
      }
    });
    host.addEventListener('mouseover', (e) => {
      const t = e.target instanceof Element ? e.target : null;
      const row = t?.closest('[data-vg-uweek]');
      if (row) {
        const idx = Number(row.getAttribute('data-vg-uweek'));
        if (!Number.isNaN(idx)) showWeekDetail(idx);
      }
    });
  }

  let archiveMapCtrl: ArchiveMapController | null = null;
  const archivePlateEl = pArchive ? document.getElementById(pArchive.plateId) : null;
  if (archiveMapData && archivePlateEl) {
    archiveMapCtrl = mountArchiveMap({
      root: archivePlateEl,
      data: archiveMapData,
      onOpenMeeting,
      onJumpCouncil,
      onJumpGroup,
      onSwitchTimeline,
    });
  }

  function redrawAll() {
    updateShelfEdges();
    thumbCtrl?.refresh();
    recentNetCtrl?.redraw();
    archiveMapCtrl?.redraw();
    drawMatrix();
    drawMap();
    drawTone();
    drawComp();
  }

  // Observe theme changes & canvas resizes
  const themeObserver = new MutationObserver(() => redrawAll());
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  let resizeRaf = 0;
  let resizeObserver: ResizeObserver | null = null;
  if ('ResizeObserver' in window) {
    resizeObserver = new ResizeObserver(() => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        redrawAll();
      });
    });
    resizeObserver.observe(root);
    root.querySelectorAll('.vg-scroll').forEach((sb) => resizeObserver!.observe(sb));
  }
  const onWindowResize = () => {
    if (fullscreenPlateId) redrawAll();
  };
  window.addEventListener('resize', onWindowResize);

  const hasOpenModalAbove = () =>
    Boolean(
      document.querySelector(
        '#sheet-backdrop[data-open="true"], #cmd-backdrop[data-open="true"], #global-cmd-backdrop[data-open="true"], #settings-backdrop[data-open="true"]',
      ),
    );

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (hasOpenModalAbove()) return;

    // Trap Tab / Shift+Tab inside the active fullscreen dialog
    if (e.key === 'Tab' && fullscreenPlateId) {
      const fsEl = document.getElementById(fullscreenPlateId);
      if (fsEl) {
        const focusables = getFocusableIn(fsEl);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const cur = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          let dest: HTMLElement | null = null;
          if (!cur || !fsEl.contains(cur)) {
            dest = e.shiftKey ? last : first;
          } else if (e.shiftKey && cur === first) {
            dest = last;
          } else if (!e.shiftKey && cur === last) {
            dest = first;
          }
          if (dest) {
            e.preventDefault();
            dest.focus({ preventScroll: true });
            dest.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
        }
      }
      return;
    }

    const activeEl = document.activeElement;
    const tag = (activeEl?.tagName || '').toLowerCase();
    const typing =
      !activeEl?.closest('[inert], [aria-hidden="true"]') &&
      (tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        (activeEl instanceof HTMLElement && activeEl.isContentEditable));
    if (typing) return;

    if (e.key === 'Escape') {
      const chip = netEvidenceEl?.querySelector<HTMLButtonElement>('[data-rn-pair][aria-expanded="true"]');
      if (chip?.offsetWidth) {
        e.preventDefault();
        chip.click();
        chip.focus();
        return;
      }
      if (fullscreenPlateId) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        exitFullscreen();
        return;
      }
      if (mapPinned || mPinned || netPinnedId !== null || activeEraFilter !== null || netFilter !== null) {
        mapPinned = null;
        mPinned = null;
        activeEraFilter = null;
        root.querySelectorAll('[data-vg-era]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
        if (netPinnedId !== null || netFilter !== null) {
          recentNetCtrl?.clearSelection();
        }
        updateMatrixReadout();
        updateMapReadout();
        redrawAll();
      }
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      toggleFullscreen(activePlateId);
    } else if (fullscreenPlateId && (e.key === 'ArrowLeft' || e.key === '[')) {
      e.preventDefault();
      const curIdx = Math.max(0, shelfItems.findIndex((item) => item.plateId === activePlateId));
      const nextIdx = (curIdx - 1 + shelfItems.length) % shelfItems.length;
      activePlateId = shelfItems[nextIdx].plateId;
      fullscreenPlateId = activePlateId;
      applyGalleryView(true, 'push');
      focusFullscreenControl('close');
    } else if (fullscreenPlateId && (e.key === 'ArrowRight' || e.key === ']')) {
      e.preventDefault();
      const curIdx = Math.max(0, shelfItems.findIndex((item) => item.plateId === activePlateId));
      const nextIdx = (curIdx + 1) % shelfItems.length;
      activePlateId = shelfItems[nextIdx].plateId;
      fullscreenPlateId = activePlateId;
      applyGalleryView(true, 'push');
      focusFullscreenControl('close');
    }
  };
  document.addEventListener('keydown', onKeyDown);

  updateScopeBanner();
  updateNetReadout();
  updateMatrixReadout();
  updateMapReadout();
  updateToneReadout();
  renderUpdatesPlate();
  applyGalleryView(true, 'none');
  restorePair();

  return {
    setScope(scope: VisualsGalleryScope) {
      currentScope = { ...scope };
      updateScopeBanner();
      drawMap();
    },
    selectSlug(slug: string, selectOpts?: { pushHistory?: boolean }) {
      const found = findVisualPlate(slug, shelfItems);
      if (!found || !validPlates.has(found.plateId)) return;
      activePlateId = found.plateId;
      showAllPlates = false;
      applyGalleryView(true, selectOpts?.pushHistory ? 'push' : 'replace');
    },
    stepPlate(delta: -1 | 1) {
      const curIdx = Math.max(0, shelfItems.findIndex((item) => item.plateId === activePlateId));
      const nextIdx = (curIdx + delta + shelfItems.length) % shelfItems.length;
      activePlateId = shelfItems[nextIdx].plateId;
      showAllPlates = false;
      applyGalleryView(true, 'push');
      if (!fullscreenPlateId) window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    toggleAllPlates() {
      if (fullscreenPlateId) exitFullscreen();
      showAllPlates = !showAllPlates;
      applyGalleryView(true, 'push');
    },
    toggleFullscreen,
    exitFullscreen,
    getDockState,
    redraw: redrawAll,
    destroy() {
      exitFullscreen();
      releaseFullscreenInert();
      shelfWrap?.dispatchEvent(new Event('vg-cleanup'));
      thumbCtrl?.destroy();
      recentNetCtrl?.destroy();
      archiveMapCtrl?.destroy();
      themeObserver.disconnect();
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', onWindowResize);
      document.removeEventListener('fullscreenchange', onNativeFsChange);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('hashchange', onHashSelect);
      window.removeEventListener('popstate', onPopState);
      container.innerHTML = '';
    },
  };
}
