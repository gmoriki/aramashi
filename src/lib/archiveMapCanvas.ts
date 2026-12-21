/**
 * 収録データの見取り図（Clean Voxel Canvas）共通コントローラ
 *
 * /about ページの AboutArchiveMap.astro と、
 * /timeline/?view=visuals の図解ギャラリー（visualsGallery.ts）の双方で共有する。
 */

export interface ArchiveMapGroup {
  id: string;
  name: string;
  councilCount: number;
  meetingCount: number;
}

export interface ArchiveMapTheme {
  slug: string;
  name: string;
  fullName: string;
  totalCount: number;
}

export interface ArchiveMapPayload {
  minYear: number;
  maxYear: number;
  peakYear: number;
  peakCount: number;
  stats: {
    meetings: number;
    councils: number;
    detailed: number;
    pending: number;
    detailedPub: number;
    current: number;
    kokkai: number;
    warp: number;
  };
  urls: {
    console: string;
    themes: string;
    meetingsBase: string;
  };
  councils: [string, string][];
  groups: ArchiveMapGroup[];
  themes: ArchiveMapTheme[];
  meetings: [number, string, number, number, number, number, number, number, string, string][];
}

export interface ArchiveMapMountOptions {
  root: HTMLElement;
  data: ArchiveMapPayload;
  onOpenMeeting?: (meetingId: string) => void;
  onJumpCouncil?: (councilId: string) => void;
  onJumpGroup?: (groupId: string) => void;
  onSwitchTimeline?: () => void;
}

export interface ArchiveMapController {
  redraw: () => void;
  destroy: () => void;
}

interface MeetingItem {
  id: number;
  meetingId: string;
  year: number;
  date: string;
  group: number;
  theme: number;
  themeMask: number;
  layer: number;
  hasDetail: boolean;
  councilIdx: number;
  councilId: string;
  council: string;
  title: string;
  x: number;
  y: number;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  delay: number;
}

interface BandDef {
  key: number;
  id?: string;
  slug?: string;
  label: string;
  sub: string;
  h: number;
  y0: number;
  y1: number;
  baseY: number;
  accent?: string;
}

interface LayoutResult {
  bands: BandDef[];
  pos: [number, number][];
  plotL: number;
  colW: number;
}

export function mountArchiveMap(opts: ArchiveMapMountOptions): ArchiveMapController {
  const { root, data: DATA, onOpenMeeting, onJumpCouncil, onJumpGroup, onSwitchTimeline } = opts;
  const canvas = root.querySelector<HTMLCanvasElement>('[data-am-canvas]');
  if (!canvas) {
    return { redraw: () => {}, destroy: () => {} };
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { redraw: () => {}, destroy: () => {} };
  }

  const roBadge = root.querySelector<HTMLElement>('[data-am-ro-badge]');
  const roTag = root.querySelector<HTMLElement>('[data-am-ro-tag]');
  const roText = root.querySelector<HTMLElement>('[data-am-ro-text]');
  const primaryLink = root.querySelector<HTMLAnchorElement>('[data-am-primary-link]');
  const primaryLinkText = root.querySelector<HTMLElement>('[data-am-primary-link-text]');
  const secondaryLink = root.querySelector<HTMLAnchorElement>('[data-am-secondary-link]');
  const secondaryLinkText = root.querySelector<HTMLElement>('[data-am-secondary-link-text]');
  const roClear = root.querySelector<HTMLButtonElement>('[data-am-ro-clear]');

  const W = 960;
  const H = 420;
  const YEAR_MIN = Math.max(2000, DATA.minYear);
  const YEAR_MAX = DATA.maxYear;
  const YEAR_N = Math.max(1, YEAR_MAX - YEAR_MIN + 1);
  const AXIS_Y = 390;
  const DOT_YEARS = 3.8;
  const DOT_BANDS = 3.2;

  const PLOT_FULL_L = 22;
  const PLOT_BAND_L = 194;
  const PLOT_R = 940;

  const prefersReduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const fmt = (n: number) => n.toLocaleString('ja-JP');

  // Theme-aware 2-tone voxel palette (Light Paper / Dark Pine Sumi)
  const VOXEL_TOP_LIGHT = ['#f59e0b', '#3ca37c', '#526b5d', '#869e91', '#c4d0c9'];
  const VOXEL_TOP_DARK = ['#fcd34d', '#98ebd0', '#ffffff', '#9dc2b0', '#587868'];

  function getPalette() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const cs = getComputedStyle(root);
    return {
      isDark,
      grid: cs.getPropertyValue('--am-grid').trim() || (isDark ? 'rgba(231,238,234,0.09)' : 'rgba(22,29,25,0.08)'),
      axis: cs.getPropertyValue('--am-axis').trim() || (isDark ? 'rgba(231,238,234,0.26)' : 'rgba(22,29,25,0.24)'),
      label: cs.getPropertyValue('--am-label').trim() || (isDark ? '#e7eeea' : '#171b18'),
      sub: cs.getPropertyValue('--am-sub').trim() || (isDark ? '#9cb2a5' : '#455249'),
      cross: cs.getPropertyValue('--am-cross').trim() || (isDark ? 'rgba(92,196,152,0.54)' : 'rgba(22,89,64,0.42)'),
      brand: cs.getPropertyValue('--am-brand').trim() || (isDark ? '#5cc498' : '#165940'),
      signal: cs.getPropertyValue('--am-signal').trim() || (isDark ? '#f59e0b' : '#9a4706'),
      layers: [
        cs.getPropertyValue('--am-c-pending').trim() || (isDark ? '#f59e0b' : '#b45309'),
        cs.getPropertyValue('--am-c-detail').trim() || (isDark ? '#5cc498' : '#165940'),
        cs.getPropertyValue('--am-c-current').trim() || (isDark ? '#d5e2da' : '#26352d'),
        cs.getPropertyValue('--am-c-kokkai').trim() || (isDark ? '#6e907f' : '#5d7468'),
        cs.getPropertyValue('--am-c-warp').trim() || (isDark ? '#3b5749' : '#a1afa7'),
      ],
      tops: isDark ? VOXEL_TOP_DARK : VOXEL_TOP_LIGHT,
      warpHi: cs.getPropertyValue('--am-c-warp-hi').trim() || (isDark ? '#6b917d' : '#566d60'),
      warpHiTop: isDark ? '#8db49f' : '#80998b',
    };
  }

  const LAYER_NAMES = [
    '議事録前（配付資料速報）',
    '要点あり',
    '省庁の現行公式ページ',
    '国会会議録（国立国会図書館）',
    '国立国会図書館 WARP',
  ];

  const VIEW_SUMMARIES: Record<string, { tag: string; text: string; href: string; linkText: string }> = {
    years: {
      tag: '年別推移',
      text: `${DATA.minYear}〜2000年の旧審議会の答申・報告は左端の「〜2000」にまとめ、2001〜${YEAR_MAX}年は年ごとに表示しています。各点をクリックすると会議名と詳細ページへのリンクを表示します。`,
      href: DATA.urls.console,
      linkText: '年表を見る',
    },
    groups: {
      tag: `所管別 · ${DATA.groups.length}区分`,
      text: `${DATA.stats.councils}会議体を所管機関ごとに分けています。帯をクリックすると該当所管の年表へ移動できます。`,
      href: DATA.urls.console,
      linkText: '年表を見る',
    },
    themes: {
      tag: `テーマ別 · ${DATA.themes.length - 1}軸`,
      text: '政策テーマ別に並べています。帯に合わせると他テーマとの横断分も含めて強調表示し、クリックでテーマ一覧ページへ移動できます。',
      href: DATA.urls.themes,
      linkText: 'テーマ一覧を見る',
    },
    layers: {
      tag: '出典と鮮度 · 5層',
      text: `省庁の現行公式ページ（${fmt(DATA.stats.current)}回）と国会会議録（${fmt(DATA.stats.kokkai)}回）に加え、過去の資料を国立国会図書館 WARP から収録しています。要点を付けた記録は全体で${fmt(DATA.stats.detailed)}件です。`,
      href: DATA.urls.console,
      linkText: '年表を見る',
    },
  };

  const items: MeetingItem[] = DATA.meetings.map((raw, id) => ({
    id,
    year: raw[0],
    date: raw[1],
    group: raw[2],
    theme: raw[3],
    themeMask: raw[4],
    layer: raw[5],
    hasDetail: raw[6] === 1,
    councilIdx: raw[7],
    councilId: DATA.councils[raw[7]][0],
    council: DATA.councils[raw[7]][1],
    title: raw[8],
    meetingId: raw[9],
    x: PLOT_FULL_L,
    y: AXIS_Y,
    sx: PLOT_FULL_L,
    sy: AXIS_Y,
    tx: PLOT_FULL_L,
    ty: AXIS_Y,
    delay: 0,
  }));

  function allocateBandHeights(maxRowsList: number[], totalH: number, gap: number, minH: number): number[] {
    const n = maxRowsList.length;
    const avail = totalH - gap * Math.max(0, n - 1);
    const weights = maxRowsList.map((r) => Math.max(1, r));
    const sumW = weights.reduce((a, b) => a + b, 0);
    const heights = weights.map((w) => Math.max(minH, (avail * w) / sumW));
    const sumH = heights.reduce((a, b) => a + b, 0);
    const scale = avail / sumH;
    return heights.map((h) => Math.floor(h * scale));
  }

  function buildLayout(view: string): LayoutResult {
    const bands: BandDef[] = [];
    const pos: [number, number][] = new Array(items.length);
    const plotL = view === 'years' ? PLOT_FULL_L : PLOT_BAND_L;
    const colW = (PLOT_R - plotL) / YEAR_N;

    if (view === 'years') {
      const byYear = new Map<number, MeetingItem[]>();
      items.forEach((it) => {
        if (!byYear.has(it.year)) byYear.set(it.year, []);
        byYear.get(it.year)!.push(it);
      });
      const layerRank: Record<number, number> = { 4: 0, 3: 1, 2: 2, 1: 3, 0: 4 };
      const maxInYear = Math.max(1, ...Array.from(byYear.values()).map((a) => a.length));
      const cols = 6;
      const maxRows = Math.ceil(maxInYear / cols);
      const stepX = Math.min(5.0, (colW - 5.2) / cols);
      const stepY = Math.min(8.2, 286 / Math.max(1, maxRows));

      byYear.forEach((arr, yr) => {
        arr.sort((a, b) => layerRank[a.layer] - layerRank[b.layer] || a.date.localeCompare(b.date));
        const colX = plotL + (yr - YEAR_MIN) * colW + 2.5;
        arr.forEach((it, k) => {
          pos[it.id] = [colX + (k % cols) * stepX, AXIS_Y - 12 - Math.floor(k / cols) * stepY];
        });
      });
      return { bands, pos, plotL, colW };
    }

    const cols = 5;
    const stepX = Math.min(4.7, (colW - 4.2) / cols);

    if (view === 'groups') {
      const buckets = new Map<string, MeetingItem[]>();
      const maxPerGroup = new Array(DATA.groups.length).fill(1);
      items.forEach((it) => {
        const k = `${it.group}:${it.year}`;
        if (!buckets.has(k)) buckets.set(k, []);
        const arr = buckets.get(k)!;
        arr.push(it);
        maxPerGroup[it.group] = Math.max(maxPerGroup[it.group], Math.ceil(arr.length / cols));
      });
      const gap = 9;
      const heights = allocateBandHeights(maxPerGroup, 356, gap, 42);
      let curY = 16;
      DATA.groups.forEach((g, idx) => {
        const h = heights[idx];
        bands.push({
          key: idx,
          id: g.id,
          label: g.name,
          sub: `${g.councilCount}会議体 · ${fmt(g.meetingCount)}回`,
          h,
          y0: curY,
          y1: curY + h,
          baseY: curY + h - 8,
        });
        curY += h + gap;
      });
      buckets.forEach((arr, k) => {
        const [gIdx, yr] = k.split(':').map(Number);
        const b = bands[gIdx];
        if (!b) return;
        const colX = plotL + (yr - YEAR_MIN) * colW + 2;
        const rows = Math.ceil(arr.length / cols);
        const stepY = Math.min(4.8, (b.h - 15) / Math.max(1, rows));
        arr.forEach((it, idx) => {
          pos[it.id] = [colX + (idx % cols) * stepX, b.baseY - Math.floor(idx / cols) * stepY];
        });
      });
      return { bands, pos, plotL, colW };
    }

    if (view === 'themes') {
      const buckets = new Map<string, MeetingItem[]>();
      const maxPerTheme = new Array(DATA.themes.length).fill(1);
      items.forEach((it) => {
        const k = `${it.theme}:${it.year}`;
        if (!buckets.has(k)) buckets.set(k, []);
        const arr = buckets.get(k)!;
        arr.push(it);
        maxPerTheme[it.theme] = Math.max(maxPerTheme[it.theme], Math.ceil(arr.length / cols));
      });
      const gap = 6;
      const heights = allocateBandHeights(maxPerTheme, 362, gap, 36);
      let curY = 10;
      DATA.themes.forEach((t, idx) => {
        const h = heights[idx];
        bands.push({
          key: idx,
          slug: t.slug,
          label: t.name,
          sub: t.slug ? `該当 ${fmt(t.totalCount)}回` : `${fmt(t.totalCount)}回`,
          h,
          y0: curY,
          y1: curY + h,
          baseY: curY + h - 7,
        });
        curY += h + gap;
      });
      buckets.forEach((arr, k) => {
        const [tIdx, yr] = k.split(':').map(Number);
        const b = bands[tIdx];
        if (!b) return;
        const colX = plotL + (yr - YEAR_MIN) * colW + 2;
        const rows = Math.ceil(arr.length / cols);
        const stepY = Math.min(4.6, (b.h - 15) / Math.max(1, rows));
        arr.forEach((it, idx) => {
          pos[it.id] = [colX + (idx % cols) * stepX, b.baseY - Math.floor(idx / cols) * stepY];
        });
      });
      return { bands, pos, plotL, colW };
    }

    // view === 'layers' (5 MECE strata)
    const buckets = new Map<string, MeetingItem[]>();
    const maxPerLayer = [1, 1, 1, 1, 1];
    items.forEach((it) => {
      const k = `${it.layer}:${it.year}`;
      if (!buckets.has(k)) buckets.set(k, []);
      const arr = buckets.get(k)!;
      arr.push(it);
      maxPerLayer[it.layer] = Math.max(maxPerLayer[it.layer], Math.ceil(arr.length / cols));
    });
    const gap = 9;
    const heights = allocateBandHeights(maxPerLayer, 358, gap, 38);
    const layerDefs = [
      { label: '議事録前・速報', sub: `${fmt(DATA.stats.pending)}回（配付資料先出し）`, accent: 'pending' },
      { label: '要点付き', sub: `${fmt(DATA.stats.detailedPub)}回（速報含め計${fmt(DATA.stats.detailed)}回）`, accent: 'detail' },
      { label: '省庁の現行公式', sub: `${fmt(DATA.stats.current)}回（文科省・内閣府等）`, accent: 'current' },
      { label: '国会会議録', sub: `${fmt(DATA.stats.kokkai)}回（国立国会図書館）`, accent: 'kokkai' },
      { label: '国会図書館 WARP', sub: `${fmt(DATA.stats.warp)}回（過去資料補完）`, accent: 'warp' },
    ];
    let curY = 14;
    layerDefs.forEach((d, idx) => {
      const h = heights[idx];
      bands.push({
        key: idx,
        label: d.label,
        sub: d.sub,
        accent: d.accent,
        h,
        y0: curY,
        y1: curY + h,
        baseY: curY + h - 8,
      });
      curY += h + gap;
    });
    buckets.forEach((arr, k) => {
      const [lIdx, yr] = k.split(':').map(Number);
      const b = bands[lIdx];
      if (!b) return;
      const colX = plotL + (yr - YEAR_MIN) * colW + 2;
      const rows = Math.ceil(arr.length / cols);
      const stepY = Math.min(4.5, (b.h - 15) / Math.max(1, rows));
      arr.forEach((it, idx) => {
        pos[it.id] = [colX + (idx % cols) * stepX, b.baseY - Math.floor(idx / cols) * stepY];
      });
    });
    return { bands, pos, plotL, colW };
  }

  const layouts: Record<string, LayoutResult> = {
    years: buildLayout('years'),
    groups: buildLayout('groups'),
    themes: buildLayout('themes'),
    layers: buildLayout('layers'),
  };

  let curView = 'years';
  let activeLayerFilter: number | null = null;
  let hoverItem: MeetingItem | null = null;
  let hoverBand: number | null = null;
  let pinnedItem: MeetingItem | null = null;
  let pinnedBand: number | null = null;
  let animStart = 0;
  let animating = false;
  let destroyed = false;
  let primaryAction: (() => void) | null = null;
  let secondaryAction: (() => void) | null = null;
  const ANIM_DUR = 640;

  function setPrimaryLink(href: string, label: string, action: (() => void) | null = null) {
    if (!primaryLink || !primaryLinkText) return;
    primaryLink.href = href;
    primaryLinkText.textContent = label;
    primaryLink.style.display = 'inline-flex';
    primaryAction = action;
  }

  function setSecondaryLink(href: string | null, label = '', action: (() => void) | null = null) {
    if (!secondaryLink || !secondaryLinkText) return;
    if (!href) {
      secondaryLink.style.display = 'none';
      secondaryAction = null;
      return;
    }
    secondaryLink.href = href;
    secondaryLinkText.textContent = label;
    secondaryLink.style.display = 'inline-flex';
    secondaryAction = action;
  }

  function updateReadout() {
    if (!roBadge || !roTag || !roText || !roClear) return;
    const focus = pinnedItem || hoverItem;
    if (focus) {
      const isPending = focus.layer === 0;
      roBadge.className = 'am-ro-badge' + (isPending ? ' is-amber' : '');
      roTag.textContent = focus.date.replace(/-/g, '.');
      const statusTxt =
        focus.layer === 0
          ? focus.hasDetail
            ? '議事録前 · 要点あり'
            : '議事録前'
          : LAYER_NAMES[focus.layer];
      const sameCount = items.filter((x) => x.councilIdx === focus.councilIdx).length;
      const hint = pinnedItem ? ` · 同会議体 ${fmt(sameCount)}回を強調中` : ' · クリックで詳細リンクを固定';

      roText.textContent = '';
      const strong = document.createElement('strong');
      strong.textContent = focus.council;
      roText.appendChild(strong);
      roText.appendChild(document.createTextNode(`　${focus.title}`));
      const sub = document.createElement('span');
      sub.className = 'am-ro-sub';
      sub.textContent = `（${statusTxt}${hint}）`;
      roText.appendChild(sub);

      const mId = focus.meetingId;
      const cId = focus.councilId;
      setPrimaryLink(
        `${DATA.urls.meetingsBase}${mId}/`,
        '会議詳細を見る',
        onOpenMeeting ? () => onOpenMeeting(mId) : null,
      );
      setSecondaryLink(
        `${DATA.urls.console}?council=${encodeURIComponent(cId)}`,
        'この会議体の年表',
        onJumpCouncil ? () => onJumpCouncil(cId) : null,
      );
      roClear.style.display = pinnedItem ? 'inline-block' : 'none';
      return;
    }

    const activeBandIdx = pinnedBand !== null ? pinnedBand : hoverBand;
    if (activeBandIdx !== null && curView === 'themes' && DATA.themes[activeBandIdx]?.slug) {
      const th = DATA.themes[activeBandIdx];
      roBadge.className = 'am-ro-badge';
      roTag.textContent = th.fullName;
      roText.textContent = `他テーマとの横断分も含め、関連する全${fmt(th.totalCount)}回を年表上で強調表示しています。`;
      setPrimaryLink(`${DATA.urls.themes}${th.slug}/`, 'このテーマを見る', null);
      setSecondaryLink(null);
      roClear.style.display = pinnedBand !== null ? 'inline-block' : 'none';
      return;
    }

    if (activeBandIdx !== null && curView === 'groups' && DATA.groups[activeBandIdx]) {
      const grp = DATA.groups[activeBandIdx];
      roBadge.className = 'am-ro-badge';
      roTag.textContent = grp.name;
      roText.textContent = `${grp.councilCount}会議体・計${fmt(grp.meetingCount)}回を収録しています。`;
      setPrimaryLink(
        `${DATA.urls.console}?group=${encodeURIComponent(grp.id)}`,
        'この所管の年表',
        onJumpGroup ? () => onJumpGroup(grp.id) : null,
      );
      setSecondaryLink(null);
      roClear.style.display = pinnedBand !== null ? 'inline-block' : 'none';
      return;
    }

    const sum = VIEW_SUMMARIES[curView];
    roBadge.className = 'am-ro-badge';
    roTag.textContent = sum.tag;
    roText.textContent = sum.text;
    setPrimaryLink(
      sum.href,
      sum.linkText,
      sum.href === DATA.urls.console && onSwitchTimeline ? () => onSwitchTimeline() : null,
    );
    setSecondaryLink(null);
    roClear.style.display = activeLayerFilter !== null ? 'inline-block' : 'none';
  }

  function setView(nextView: string, instant = false) {
    curView = nextView;
    pinnedBand = null;
    hoverBand = null;
    const lay = layouts[curView];
    const now = performance.now();
    items.forEach((it) => {
      const [tx, ty] = lay.pos[it.id];
      if (instant || prefersReduced) {
        it.x = it.sx = it.tx = tx;
        it.y = it.sy = it.ty = ty;
        it.delay = 0;
      } else {
        it.sx = it.x;
        it.sy = it.y;
        it.tx = tx;
        it.ty = ty;
        it.delay = ((it.year - YEAR_MIN) / Math.max(1, YEAR_N - 1)) * 130;
      }
    });
    animStart = now;
    animating = !(instant || prefersReduced);
    root.querySelectorAll('[data-am-view]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-am-view') === curView));
    });
    updateReadout();
    requestDraw();
  }

  function easeOutQuart(t: number) {
    return 1 - Math.pow(1 - t, 4);
  }

  function setupDpr() {
    if (canvas!.closest('.vg-plate-hidden')) return;
    const fsSection = canvas!.closest('.vg-section.vg-is-fullscreen');
    if (fsSection) {
      const scrollBox = canvas!.parentElement;
      if (scrollBox) {
        const availW = Math.floor(scrollBox.clientWidth - 4);
        const availH = Math.floor(scrollBox.clientHeight - 4);
        if (availW < 40) return;
        if (window.innerWidth <= 720) {
          // Narrow portrait mobile fullscreen: preserve readable width & allow horizontal scroll
          const targetH = Math.max(260, Math.min(440, Math.floor(window.innerHeight * 0.56)));
          const readableScale = Math.max(720 / W, Math.min(1, targetH / H));
          const fitW = Math.round(W * readableScale);
          const fitH = Math.round(H * readableScale);
          canvas!.style.width = `${fitW}px`;
          canvas!.style.height = `${fitH}px`;
        } else {
          if (availH < 40) return;
          const fitScale = Math.min(availW / W, availH / H);
          const fitW = Math.max(120, Math.floor(W * fitScale));
          const fitH = Math.max(60, Math.floor(H * fitScale));
          canvas!.style.width = `${fitW}px`;
          canvas!.style.height = `${fitH}px`;
        }
      }
    } else {
      if (canvas!.style.width) canvas!.style.width = '';
      if (canvas!.style.height) canvas!.style.height = '';
    }
    const rectW = canvas!.getBoundingClientRect().width || W;
    const scale = Math.min(window.devicePixelRatio || 1, 2.5) * Math.max(1, rectW / W);
    const targetW = Math.round(W * scale);
    const targetH = Math.round(H * scale);
    if (canvas!.width !== targetW || canvas!.height !== targetH) {
      canvas!.width = targetW;
      canvas!.height = targetH;
    }
    ctx!.setTransform(scale, 0, 0, scale, 0, 0);
  }

  let rafPending = false;
  function requestDraw() {
    if (destroyed || rafPending) return;
    rafPending = true;
    requestAnimationFrame(draw);
  }

  function draw(now: number) {
    rafPending = false;
    if (destroyed) return;
    const pal = getPalette();
    ctx!.clearRect(0, 0, W, H);

    let stillMoving = false;
    if (animating) {
      items.forEach((it) => {
        const elapsed = now - animStart - it.delay;
        if (elapsed <= 0) {
          it.x = it.sx;
          it.y = it.sy;
          stillMoving = true;
        } else if (elapsed < ANIM_DUR) {
          const e = easeOutQuart(elapsed / ANIM_DUR);
          it.x = it.sx + (it.tx - it.sx) * e;
          it.y = it.sy + (it.ty - it.sy) * e;
          stillMoving = true;
        } else {
          it.x = it.tx;
          it.y = it.ty;
        }
      });
      animating = stillMoving;
    }

    const lay = layouts[curView];
    const plotL = lay.plotL;
    const colW = lay.colW;

    // 1. Vertical 5-year meridian lines & bottom timeline axis
    ctx!.save();
    ctx!.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx!.textAlign = 'center';
    for (let yr = YEAR_MIN; yr <= YEAR_MAX; yr++) {
      const isMajor = yr === YEAR_MIN || yr === 2001 || yr % 5 === 0;
      const xStart = plotL + (yr - YEAR_MIN) * colW;
      const xCenter = xStart + colW * 0.45;
      if (isMajor) {
        ctx!.strokeStyle = pal.grid;
        ctx!.lineWidth = 1;
        ctx!.beginPath();
        ctx!.moveTo(xStart, 10);
        ctx!.lineTo(xStart, AXIS_Y);
        ctx!.stroke();

        ctx!.fillStyle = pal.sub;
        const historical = yr === 2000;
        if (historical) ctx!.textAlign = 'right';
        ctx!.fillText(historical ? '〜2000' : String(yr), historical ? xStart + colW - 4 : xCenter, AXIS_Y + 18);
        ctx!.textAlign = 'center';
      }
    }
    ctx!.strokeStyle = pal.axis;
    ctx!.lineWidth = 1;
    ctx!.beginPath();
    ctx!.moveTo(plotL, AXIS_Y);
    ctx!.lineTo(PLOT_R, AXIS_Y);
    ctx!.stroke();

    if (YEAR_MAX % 5 !== 0) {
      ctx!.fillStyle = pal.brand;
      ctx!.fillText(String(YEAR_MAX).slice(2), plotL + (YEAR_MAX - YEAR_MIN) * colW + colW * 0.45, AXIS_Y + 18);
    }

    if (curView === 'years') {
      const peakX = plotL + (DATA.peakYear - YEAR_MIN) * colW + colW * 0.5;
      const peakItemY = items
        .filter((it) => it.year === DATA.peakYear)
        .reduce((minY, it) => Math.min(minY, it.ty), AXIS_Y);
      ctx!.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx!.fillStyle = pal.sub;
      ctx!.textAlign = 'right';
      ctx!.fillText(`${DATA.peakYear}年 · ${fmt(DATA.peakCount)}回`, Math.min(PLOT_R, peakX + 16), Math.max(24, peakItemY - 14));

      if (YEAR_MIN <= 2021 && YEAR_MAX >= 2021) {
        const x2021 = plotL + (2021 - YEAR_MIN) * colW;
        ctx!.strokeStyle = pal.cross;
        ctx!.setLineDash([2, 3]);
        ctx!.beginPath();
        ctx!.moveTo(x2021, 56);
        ctx!.lineTo(x2021, AXIS_Y);
        ctx!.stroke();
        ctx!.setLineDash([]);
        ctx!.fillStyle = pal.brand;
        ctx!.fillRect(x2021 - 2.5, 53.5, 5, 5);
        ctx!.textAlign = 'left';
        ctx!.fillStyle = pal.brand;
        ctx!.font = '600 11px "Gen Interface JP", "Hiragino Sans", sans-serif';
        ctx!.fillText('2021年〜 議論が急増', x2021 + 8, 60);
      }
    }
    ctx!.restore();

    // 2. Band rails & labels for segmented views
    const activeBandIdx = pinnedBand !== null ? pinnedBand : hoverBand;
    if (curView !== 'years') {
      ctx!.save();
      lay.bands.forEach((b, idx) => {
        const isHi = activeBandIdx === idx;
        ctx!.strokeStyle = isHi ? pal.cross : pal.grid;
        ctx!.lineWidth = 1;
        ctx!.beginPath();
        ctx!.moveTo(14, b.y1);
        ctx!.lineTo(PLOT_R, b.y1);
        ctx!.stroke();

        if (b.accent) {
          const cMap: Record<string, string> = {
            pending: pal.layers[0],
            detail: pal.layers[1],
            current: pal.layers[2],
            kokkai: pal.layers[3],
            warp: pal.warpHi,
          };
          ctx!.fillStyle = cMap[b.accent] || pal.brand;
          ctx!.fillRect(8, b.y0 + 5, 4, b.h - 10);
        }

        const midY = b.y0 + Math.min(20, b.h * 0.44);
        ctx!.textAlign = 'left';
        ctx!.font = (isHi ? '700' : '600') + ' 12px "Gen Interface JP", "Hiragino Sans", sans-serif';
        ctx!.fillStyle = isHi ? pal.brand : pal.label;
        ctx!.fillText(b.label, 18, midY);

        ctx!.font = '500 10.5px "Gen Interface JP", "Hiragino Sans", sans-serif';
        ctx!.fillStyle = pal.sub;
        ctx!.fillText(b.sub, 18, midY + 14);
      });
      ctx!.restore();
    }

    // 3. Draw all real meeting blocks as crisp 2-tone micro-voxels
    const dotSize = curView === 'years' ? DOT_YEARS : DOT_BANDS;
    const topH = Math.max(1, Math.round(dotSize * 0.36 * 2) * 0.5);
    const focus = pinnedItem || hoverItem;
    const focusCouncil = focus ? focus.councilIdx : -1;
    const themeBit = curView === 'themes' && activeBandIdx !== null && DATA.themes[activeBandIdx]?.slug ? 1 << activeBandIdx : 0;
    const groupFilter = curView === 'groups' && activeBandIdx !== null ? activeBandIdx : -1;

    items.forEach((it) => {
      let alpha = 1;
      const isWarpHi = curView === 'layers' && it.layer === 4;
      let color = isWarpHi ? pal.warpHi : pal.layers[it.layer];
      let topColor = isWarpHi ? pal.warpHiTop : pal.tops[it.layer];

      if (activeLayerFilter !== null && it.layer !== activeLayerFilter) {
        alpha = 0.14;
      } else if (focusCouncil !== -1) {
        alpha = it.councilIdx === focusCouncil ? 1 : 0.16;
      } else if (themeBit !== 0) {
        const match = (it.themeMask & themeBit) !== 0;
        alpha = match ? 1 : 0.14;
        if (match && it.layer >= 2) {
          color = pal.brand;
          topColor = pal.tops[1];
        }
      } else if (groupFilter !== -1) {
        alpha = it.group === groupFilter ? 1 : 0.18;
      }

      const bx = Math.round(it.x * 2) * 0.5;
      const by = Math.round(it.y * 2) * 0.5;
      ctx!.globalAlpha = alpha;
      ctx!.fillStyle = color;
      ctx!.fillRect(bx, by, dotSize, dotSize);
      if (alpha > 0.3) {
        ctx!.globalAlpha = alpha * 0.88;
        ctx!.fillStyle = topColor;
        ctx!.fillRect(bx, by, dotSize, topH);
      }
    });
    ctx!.globalAlpha = 1;

    // 4. Precision square voxel crosshair on focused meeting
    if (focus) {
      const cx = focus.x + dotSize / 2;
      const cy = focus.y + dotSize / 2;
      ctx!.save();
      ctx!.strokeStyle = pal.cross;
      ctx!.lineWidth = 1;
      ctx!.setLineDash([2, 3]);
      ctx!.beginPath();
      ctx!.moveTo(cx, 10);
      ctx!.lineTo(cx, AXIS_Y);
      ctx!.moveTo(plotL, cy);
      ctx!.lineTo(PLOT_R, cy);
      ctx!.stroke();
      ctx!.setLineDash([]);

      ctx!.strokeStyle = focus.layer === 0 ? pal.signal : pal.brand;
      ctx!.lineWidth = 1.5;
      ctx!.strokeRect(focus.x - 2.5, focus.y - 2.5, dotSize + 5, dotSize + 5);
      ctx!.restore();
    }

    if (animating) requestDraw();
  }

  function getCanvasCoords(e: MouseEvent): [number, number] {
    const rect = canvas!.getBoundingClientRect();
    return [((e.clientX - rect.left) / rect.width) * W, ((e.clientY - rect.top) / rect.height) * H];
  }

  function findNearest(mx: number, my: number): MeetingItem | null {
    const dotSize = curView === 'years' ? DOT_YEARS : DOT_BANDS;
    let best: MeetingItem | null = null;
    let bestD2 = 81;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (activeLayerFilter !== null && it.layer !== activeLayerFilter) continue;
      const dx = it.x + dotSize / 2 - mx;
      const dy = it.y + dotSize / 2 - my;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = it;
      }
    }
    return best;
  }

  function findBand(mx: number, my: number): number | null {
    if (curView === 'years') return null;
    const bands = layouts[curView].bands;
    for (let i = 0; i < bands.length; i++) {
      if (my >= bands[i].y0 && my <= bands[i].y1 && mx >= 8 && mx <= PLOT_R) {
        return i;
      }
    }
    return null;
  }

  const onMouseMove = (e: MouseEvent) => {
    const [mx, my] = getCanvasCoords(e);
    const nearest = findNearest(mx, my);
    const nextBand = !nearest ? findBand(mx, my) : null;
    if (nearest !== hoverItem || nextBand !== hoverBand) {
      hoverItem = nearest;
      hoverBand = nextBand;
      updateReadout();
      requestDraw();
    }
  };

  const onMouseLeave = () => {
    if (hoverItem || hoverBand !== null) {
      hoverItem = null;
      hoverBand = null;
      updateReadout();
      requestDraw();
    }
  };

  const onClick = (e: MouseEvent) => {
    const [mx, my] = getCanvasCoords(e);
    const nearest = findNearest(mx, my);
    if (nearest) {
      pinnedBand = null;
      pinnedItem = pinnedItem === nearest ? null : nearest;
    } else {
      const band = findBand(mx, my);
      pinnedItem = null;
      pinnedBand = band !== null && pinnedBand !== band ? band : null;
    }
    updateReadout();
    requestDraw();
  };

  canvas.addEventListener('mousemove', onMouseMove);
  canvas.addEventListener('mouseleave', onMouseLeave);
  canvas.addEventListener('click', onClick);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.key !== 'Escape') return;
    if (canvas!.closest('.vg-plate-hidden')) return;
    const active = document.activeElement;
    if (
      active &&
      !active.closest('[inert], [aria-hidden="true"]') &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        (active instanceof HTMLElement && active.isContentEditable))
    ) {
      return;
    }
    if (
      document.querySelector(
        '#sheet-backdrop[data-open="true"], #cmd-backdrop[data-open="true"], #global-cmd-backdrop[data-open="true"], #settings-backdrop[data-open="true"]',
      )
    ) {
      return;
    }
    if (document.documentElement.hasAttribute('data-vg-fullscreen')) return;
    if (pinnedItem || pinnedBand !== null || activeLayerFilter !== null) {
      pinnedItem = null;
      pinnedBand = null;
      activeLayerFilter = null;
      root.querySelectorAll('[data-am-layer]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      updateReadout();
      requestDraw();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  const onPrimaryClick = (e: MouseEvent) => {
    if (!primaryAction || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    primaryAction();
  };
  const onSecondaryClick = (e: MouseEvent) => {
    if (!secondaryAction || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    secondaryAction();
  };
  primaryLink?.addEventListener('click', onPrimaryClick);
  secondaryLink?.addEventListener('click', onSecondaryClick);

  root.querySelectorAll('[data-am-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.getAttribute('data-am-view');
      if (v && layouts[v]) setView(v);
    });
  });

  root.querySelectorAll('[data-am-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.getAttribute('data-am-layer'));
      activeLayerFilter = activeLayerFilter === val ? null : val;
      root.querySelectorAll('[data-am-layer]').forEach((b) => {
        b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-am-layer')) === activeLayerFilter));
      });
      updateReadout();
      requestDraw();
    });
  });

  roClear?.addEventListener('click', () => {
    pinnedItem = null;
    pinnedBand = null;
    activeLayerFilter = null;
    root.querySelectorAll('[data-am-layer]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    updateReadout();
    requestDraw();
  });

  const themeObserver = new MutationObserver(() => requestDraw());
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  let resizeRaf = 0;
  let resizeObserver: ResizeObserver | null = null;
  if ('ResizeObserver' in window) {
    resizeObserver = new ResizeObserver(() => {
      if (destroyed || resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        if (destroyed) return;
        setupDpr();
        requestDraw();
      });
    });
    resizeObserver.observe(canvas.parentElement || canvas);
  }

  setupDpr();
  setView('years', true);

  return {
    redraw() {
      if (destroyed) return;
      setupDpr();
      requestDraw();
    },
    destroy() {
      destroyed = true;
      canvas.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mouseleave', onMouseLeave);
      canvas.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKeyDown);
      primaryLink?.removeEventListener('click', onPrimaryClick);
      secondaryLink?.removeEventListener('click', onSecondaryClick);
      themeObserver.disconnect();
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeObserver?.disconnect();
    },
  };
}
