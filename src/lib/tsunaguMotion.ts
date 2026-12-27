/**
 * あらまし LP（建築製図線画×マイクロスクエア粒子）× つなぐさんのモーショングラフィックス。
 *
 * 文字列を返す関数は frontmatter（SSR）からも呼ぶので、document / window に触れない。
 * 時刻はすべて「開始ms 長さms」で、moveParts が --p / --m / --s に直す。
 * 見た目は styles/tsunaguMotion.css が持ち、既定値が 1 なので、JS が動かなくても完成図が見える。
 */

// ── 部品 ──────────────────────────────────────────────

// tonari marks の図形。脚とスカートは動かさず、上半身だけがうなずく。
const guideColors = {
  light: { skirt: '#165940', side: '#c85d28', hair: '#5c4030', ear: '#462818', face: '#e6d6ba', eye: '#2c1e16', stem: '#5c4030', bulb: '#c85d28' },
  dark: { skirt: '#5cc498', side: '#e07840', hair: '#88644c', ear: '#26160e', face: '#ece0ca', eye: '#22150e', stem: '#99aca0', bulb: '#fbbf24' },
};

export function noddingTsunaguSvg(times: string): string {
  return (['light', 'dark'] as const).map(theme => {
    const c = guideColors[theme];
    return `<g class="tn-for-${theme}" fill="none">
      <path d="M10.5 20.5h10l3.3 9a1 1 0 0 1-.9 1.3H8.1a1 1 0 0 1-.9-1.3Z" fill="${c.skirt}"/>
      <path d="M11 20.5 5.8 29.5a1 1 0 0 0 .9 1.3h5.1l1-10.3ZM20 20.5l5.2 9a1 1 0 0 1-.9 1.3h-4.7l-1-10.3Z" fill="${c.side}"/>
      <g class="kd-nod" data-move="${times}">
        <path d="M15.5 7.2c4.8-1.2 9.4 1.3 12 5.7 1.4 2.3 2.8 2.4 3.7 1.4-1 2.9-3.7 4.6-7.1 4.4-2.2-.1-3.8-1-4.8-2.2l.6-8.4Z" fill="${c.hair}"/>
        <path d="M3.2 8.8 8.5 7.4v13.2l-5.3-1.3Z" fill="${c.side}"/>
        <ellipse cx="5.8" cy="14" rx="1.4" ry="2.3" fill="${c.ear}"/>
        <rect x="8.5" y="7.4" width="14.2" height="13.2" rx="1.8" fill="${c.face}"/>
        ${theme === 'light' ? '<path d="M8.5 19.2h14.2v.4a1.2 1.2 0 0 1-1.2 1h-13Z" fill="#d5c19f"/>' : ''}
        <circle cx="13.2" cy="13.8" r="1.2" fill="${c.eye}"/><circle cx="18.2" cy="13.8" r="1.2" fill="${c.eye}"/>
        <path d="M5.8 8V5.6" stroke="${c.stem}" stroke-width="1.4" stroke-linecap="round"/>
        <circle cx="5.8" cy="4.6" r="1.5" fill="${c.bulb}"/>
      </g>
    </g>`;
  }).join('');
}

/** あらまし時計台の建築線画エンブレム（48×48 座標系・LP 準拠の極細線画）。 */
export function aramashiEmblem(x: number, y: number, scale: number, from: number): string {
  return `<g transform="translate(${x} ${y}) scale(${scale})">
    <g class="kd-beat" data-move="${from} 620">
      ${frame(0, 0, 48, 48, 'brand')}
      <path class="kd-arch" d="M8 34H40M17 34V13H31V34M10 34V23H17M31 23H38V34M24 7.5V13"/>
      <rect class="kd-arch-signal" x="20.5" y="16.5" width="7" height="7"/>
      <rect class="kd-beacon" x="22.5" y="4.5" width="3" height="2.4"/>
      <path class="kd-arch-brand" d="M15 41 21 34M33 41 27 34"/>
    </g>
  </g>`;
}

/** 自分で描かれていく直交ガイド線と、上を走る四角い光。returning は公式原本へ戻る道（--signal）。 */
export function roadSvg(d: string, times: string, returning = false): string {
  return `<g class="kd-way${returning ? ' kd-return' : ''}">
    <path class="kd-base" d="${d}"/>
    <path class="kd-road" d="${d}" pathLength="100" data-move="${times}"/>
    <path class="kd-light" d="${d}" pathLength="100" data-move="${times}"/>
  </g>`;
}

/** LP の星屑にならった、マイクロスクエアの放射はじけ。 */
export function burstSvg(x: number, y: number, from: number, length = 720): string {
  return Array.from({ length: 8 }, (_, i) => {
    const s = i % 2 ? 3 : 4;
    return `<g transform="rotate(${22 + i * 45} ${x} ${y})"><rect class="kd-burst${i % 4 === 0 ? ' kd-petal' : ''}" x="${x + 22}" y="${y - s / 2}" width="${s}" height="${s}" data-move="${from + (i % 3) * 60} ${length}"/></g>`;
  }).join('');
}

/** 四角い建築印のチェック。 */
export function tickSvg(cx: number, cy: number, from: number): string {
  return `<g transform="translate(${cx} ${cy})">
    <rect class="kd-ring" x="-9" y="-9" width="18" height="18" rx="2" data-move="${from} 620"/>
    <rect class="kd-pop kd-disc" x="-9" y="-9" width="18" height="18" rx="2" data-pop="${from} 400"/>
    <path class="kd-tick" d="m-4.2.2 3 3L4.4-3.2" pathLength="1" data-at="${from + 170} 300"/>
  </g>`;
}

// 16×16 のシャープな建築アイコン。
const glyphs = {
  ministry: 'M2 6.3 8 3l6 3.3ZM4 6.5v6M8 6.5v6M12 6.5v6M2.3 13h11.4',
  diet: 'M8 2v2.4M5.8 7.8V5.6L8 4.4l2.2 1.2v2.2M2 13.2V7.8h12v5.4M1.6 13.4h12.8M5 10.4v2.8M8 10.4v2.8M11 10.4v2.8',
  archive: 'M2.3 3h11.4v3.2H2.3ZM3.4 6.2v7.2h9.2V6.2M6.4 8.8h3.2',
  document: 'M3.8 2.3h5.4l3 3v8.4H3.8ZM9 2.5v3h3M6 8.4h4M6 11h4',
  list: 'M2.4 4h1M2.4 8h1M2.4 12h1M6 4h7.6M6 8h7.6M6 12h5',
  robot: 'M2.8 5h10.4v8.2H2.8ZM8 2.4V5M6 8.2v.8M10 8.2v.8M6 11h4',
  person: 'M8 7.6a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8ZM3.2 13.6c.5-2.5 2.3-3.9 4.8-3.9s4.3 1.4 4.8 3.9',
};
type Glyph = keyof typeof glyphs;

function glyph(name: Glyph, x: number, y: number, size: number, cls = 'kd-glyph'): string {
  return `<path class="${cls}" transform="translate(${x} ${y}) scale(${size / 16})" d="${glyphs[name]}"/>`;
}

function text(x: number, y: number, size: number, body: string, tone = '', anchor = 'start'): string {
  return `<text${tone && ` class="${tone}"`} x="${x}" y="${y}" font-size="${size}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}>${body}</text>`;
}

/** 建築製図フレーム（極細直角枠＋四隅に2pxのレジストレーション角点）。 */
function frame(x: number, y: number, w: number, h: number, variant: 'ink' | 'brand' | 'signal' = 'ink'): string {
  const cls = variant === 'brand' ? 'kd-paper-brand' : variant === 'signal' ? 'kd-paper-signal' : 'kd-paper';
  const dot = variant === 'brand' ? 'kd-corner' : variant === 'signal' ? 'kd-corner-signal' : 'kd-corner-ink';
  return `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="2"/>`
    + `<rect class="${dot}" x="${x - 1}" y="${y - 1}" width="2.5" height="2.5"/>`
    + `<rect class="${dot}" x="${x + w - 1.5}" y="${y - 1}" width="2.5" height="2.5"/>`
    + `<rect class="${dot}" x="${x - 1}" y="${y + h - 1.5}" width="2.5" height="2.5"/>`
    + `<rect class="${dot}" x="${x + w - 1.5}" y="${y + h - 1.5}" width="2.5" height="2.5"/>`;
}

function pop(from: number, body: string): string {
  return `<g class="kd-pop" data-pop="${from} 440">${body}</g>`;
}

function rise(from: number, body: string, dx = 0, dy = 10, turn = 0): string {
  return `<g class="kd-rise" style="--dx:${dx}px;--dy:${dy}px;--turn:${turn}deg" data-pop="${from} 480">${body}</g>`;
}

/** 散らばった粒や部品が建築線図へ静かに整列する（LP の収束感）。 */
function converge(from: number, len: number, body: string, dx: number, dy: number, turn = 0): string {
  return `<g class="kd-converge" style="--dx:${dx}px;--dy:${dy}px;--turn:${turn}deg" data-at="${from} ${len}">${body}</g>`;
}

function guide(x: number, y: number, scale: number, times: string): string {
  return `<g transform="translate(${x} ${y}) scale(${scale})">${noddingTsunaguSvg(times)}</g>`;
}

/** LP の象徴である「琥珀 T字ビーコン」（縦刻み＋頭頂の横バー＋四角い波紋）。 */
function amberBeacon(x: number, y: number, from: number, h = 16): string {
  const half = h / 2;
  return `<g transform="translate(${x} ${y})">
    <rect class="kd-ring kd-ring-signal" x="-7" y="-7" width="14" height="14" rx="1" data-move="${from} 660"/>
    <g class="kd-pop" data-pop="${from} 420">
      <rect class="kd-beacon" x="-1.25" y="${-half}" width="2.5" height="${h}"/>
      <rect class="kd-beacon" x="-4.5" y="${-half - 4}" width="9" height="2.2"/>
    </g>
  </g>`;
}

/** 建築線画の「教職員」アクター（中心 cx, 足元 bottomY, scale）。highlight=true は緑＋琥珀の胸印。 */
function staffActor(cx: number, bottomY: number, scale: number, highlight = false): string {
  const bodyCls = highlight ? 'kd-arch-brand' : 'kd-arch';
  const dotCls = highlight ? 'kd-sq-signal' : 'kd-sq-brand';
  return `<g transform="translate(${cx} ${bottomY}) scale(${scale})">
    <rect class="${bodyCls}" x="-7" y="-36" width="14" height="12" rx="1"/>
    <rect class="kd-sq-ink" x="-3.5" y="-31.5" width="2" height="2"/>
    <rect class="kd-sq-ink" x="1.5" y="-31.5" width="2" height="2"/>
    <path class="${bodyCls}" d="M-11 -6V-21H11V-6M-5 -6V0M5 -6V0"/>
    <rect class="${dotCls}" x="-2" y="-16" width="4" height="4"/>
  </g>`;
}

/** 建築線画の「AI エージェント」アクター（中心 cx, 足元 bottomY, scale）。 */
function aiActor(cx: number, bottomY: number, scale: number): string {
  return `<g transform="translate(${cx} ${bottomY}) scale(${scale})">
    <path class="kd-arch-signal" d="M0 -42V-36"/>
    <rect class="kd-beacon" x="-2" y="-45" width="4" height="3"/>
    <rect class="kd-arch-signal" x="-10" y="-36" width="20" height="14" rx="1"/>
    <rect class="kd-sq-signal" x="-5.5" y="-31" width="3" height="3"/>
    <rect class="kd-sq-signal" x="2.5" y="-31" width="3" height="3"/>
    <path class="kd-arch" d="M-9 -22V-8H9V-22M-4 -8V0M4 -8V0"/>
    <path class="kd-arch-brand" d="M-5 -15H5"/>
  </g>`;
}

/** 学内資料ミニシート（x, y は左上）。 */
function docSketch(x: number, y: number): string {
  return `<g transform="translate(${x} ${y})">
    <rect class="kd-paper" x="0" y="0" width="18" height="24" rx="1"/>
    <path class="kd-arch-brand" d="M3.5 6.5H14.5M3.5 11.5H14.5M3.5 16.5H11"/>
  </g>`;
}

/** LP の大学時計台＋両翼＋並木道パースの建築線画（基準座標: 中心 cx, 地平線 groundY, スケール s）。 */
function lpCampusDraft(cx: number, groundY: number, scale: number, from: number, compact = false): string {
  const draw = (d: string, cls: string, delay: number, len = 560) =>
    `<path class="${cls} kd-draw" d="${d}" pathLength="100" data-at="${from + delay} ${len}"/>`;
  const starSeeds: [number, number, number, number, string, number][] = compact
    ? [
      [-48, -28, -14, -14, 'kd-sq-brand', 180],
      [48, -26, 14, -14, 'kd-sq-signal', 240],
      [-32, -46, -10, -16, 'kd-sq-wire', 280],
      [34, -44, 12, -14, 'kd-sq-brand', 320],
    ]
    : [
      [-76, -28, -28, -20, 'kd-sq-brand', 180],
      [-64, -22, -16, -26, 'kd-sq-signal', 240],
      [-46, -24, -20, -14, 'kd-sq-ink', 300],
      [46, -24, 22, -18, 'kd-sq-brand', 210],
      [66, -26, 26, -22, 'kd-sq-signal', 280],
      [78, -20, 18, -12, 'kd-sq-wire', 340],
      [-92, -14, -24, 12, 'kd-sq-wire-ink', 260],
      [92, -14, 24, 10, 'kd-sq-brand', 320],
    ];
  return `<g transform="translate(${cx} ${groundY}) scale(${scale})">
    ${draw(compact ? 'M-62 0H62' : 'M-112 0H112', 'kd-arch-soft', 0, 520)}
    ${draw(compact ? 'M-14 0L-42 18M14 0L42 18' : 'M-18 0L-66 26M18 0L66 26', 'kd-arch-soft', 120, 500)}
    ${draw(compact ? 'M0 4V14' : 'M0 4V11M0 15V22', 'kd-arch-brand', 260, 420)}
    ${draw('M-16 0V-58H16V0', 'kd-arch', 140, 620)}
    ${draw('M-10 -58V-66H10V-58M0 -66V-76', 'kd-arch', 240, 480)}
    ${draw('M-46 0V-24H-16M16 -24H46V0', 'kd-arch', 220, 540)}
    ${draw('M-6 0V-14H6V0', 'kd-arch-brand', 360, 420)}
    ${draw('M-37 -16h4v8h-4ZM-27 -16h4v8h-4ZM23 -16h4v8h-4ZM33 -16h4v8h-4Z', 'kd-arch-soft', 420, 460)}
    <g class="kd-pop" data-pop="${from + 480} 440">
      <rect class="kd-arch-signal" x="-8" y="-48" width="16" height="16"/>
      <path class="kd-arch-signal" d="M0 -40V-45M0 -40H4.5"/>
      <rect class="kd-beacon" x="-2.5" y="-81" width="5" height="3.5"/>
    </g>
    ${compact ? '' : draw('M-72 0V-16M-82 -16h20v-18h-20ZM72 0V-16M62 -16h20v-18h-20Z', 'kd-arch-soft', 320, 520)}
    ${starSeeds.map(([x, y, dx, dy, cls, d]) =>
      converge(from + d, 680, `<rect class="${cls}" x="${x}" y="${y}" width="3" height="3"/>`, dx, dy, 45)).join('')}
  </g>`;
}

// ── 案内モーダルの3シーン（各 360×200・6秒・LP 建築製図×星粒美学） ──

export function introScenes(): string[] {
  // 01 散らばる省庁の粒が、LP の「時計台＋背面線表ホライズン」へ整列。つなぐさんは右下に小さく添える。
  const sources: [Glyph, string, number, number][] = [
    ['ministry', '文科省', 14, -18],
    ['ministry', '内閣府', 99, -8],
    ['diet', '国会', 184, 8],
    ['archive', 'WARP', 269, 18],
  ];
  const collect = sources.map(([, , x], i) => {
    const cx = x + 38.5;
    const toHorizon = cx < 166
      ? `M${cx} 36V44Q${cx} 50 ${cx + 6} 50H160Q166 50 166 56V64`
      : `M${cx} 36V44Q${cx} 50 ${cx - 6} 50H172Q166 50 166 56V64`;
    return roadSvg(toHorizon, `${560 + i * 120} 540`);
  }).join('')
    + sources.map(([icon, name, x, dx], i) => {
      const pad = name.length === 2 ? 15 : 9;
      return converge(40 + i * 110, 520,
        frame(x, 10, 77, 26, 'ink') + glyph(icon, x + pad, 16, 14, 'kd-glyph') + text(x + pad + 18, 27.5, 12, name),
        dx, -10, 0);
    }).join('')
    // LP の背面線表ホライズン2本
    + '<path class="kd-arch-soft kd-draw" d="M24 108H306" pathLength="100" data-at="1200 580"/>'
    + '<path class="kd-arch-dash kd-draw" d="M24 128H306" pathLength="100" data-at="1360 580"/>'
    + [42, 82, 246].map((tx, i) =>
      `<rect class="kd-tickmark kd-pop" x="${tx - 1}" y="102" width="2.2" height="12" data-pop="${1660 + i * 110} 360"/>`).join('')
    + [58, 100, 230, 272].map((tx, i) =>
      `<rect class="kd-tickmark kd-pop" x="${tx - 1}" y="123" width="2" height="10" data-pop="${1820 + i * 100} 360"/>`).join('')
    + amberBeacon(288, 108, 2320, 14)
    // 主役：LP の大学時計台＋両翼＋並木道パース
    + lpCampusDraft(166, 160, 0.94, 1080)
    // つなぐさんは右下に小さく控えてうなずく
    + '<path class="kd-arch-soft kd-draw" d="M294 184H342" pathLength="100" data-at="2440 420"/>'
    + guide(296, 138, 1.45, '2720 1150')
    + burstSvg(288, 100, 2380, 680);

  // 02 建築線表の「琥珀 T字ビーコン（今回）」からガイド線が降り、差分と部署・公式PDFが開く。
  const changes = rise(0,
      frame(14, 10, 332, 48, 'ink')
      + text(26, 39, 13, '質保証部会')
      + '<path class="kd-arch-dash kd-draw" d="M110 36H330" pathLength="100" data-at="180 460"/>'
      + '<path class="kd-arch-soft kd-draw" d="M110 36H306" pathLength="100" data-at="240 480"/>'
      + [136, 184, 236].map((tx, i) =>
        `<rect class="kd-tickmark kd-pop" x="${tx - 1.2}" y="29" width="2.4" height="14" data-pop="${440 + i * 110} 360"/>`).join('')
      + `<g class="kd-fade" data-at="660 280">${text(236, 22, 10, '前回', 'kd-note', 'middle')}</g>`
      + `<g class="kd-fade" data-at="840 300">${text(296, 22, 10.5, '今回', 'kd-change', 'middle')}</g>`
      + amberBeacon(296, 36, 820, 12),
      0, -8, 0)
    + roadSvg('M296 58V64Q296 68 292 68H120Q116 68 116 72V78', '1140 560', true)
    + roadSvg('M216 112H236', '2780 420')
    + roadSvg('M216 156H236', '3180 480', true)
    + rise(1580,
      frame(14, 78, 202, 112, 'signal')
      + '<rect class="kd-beacon" x="26" y="94" width="6" height="6"/>'
      + text(39, 101.5, 13, '前回からの変化', 'kd-change')
      + '<path class="kd-rule" d="M24 111H206"/>'
      + text(27, 130, 12, '学部のみ対象', 'kd-note')
      + '<rect class="kd-strike kd-write" x="26" y="125" width="74" height="1.3" data-at="2020 360"/>',
      0, 12, 0)
    + '<rect class="kd-sweep" x="24" y="143" width="182" height="34" rx="2" data-move="2200 560"/>'
    + '<rect class="kd-beam" x="24" y="143" width="12" height="34" data-move="2200 560"/>'
    + `<g class="kd-fade" data-at="2440 340">${text(115, 165, 14, '大学院まで対象を拡大', 'kd-change', 'middle')}</g>`
    + pop(3080,
      frame(236, 78, 110, 52, 'ink')
      + glyph('person', 245, 86, 14, 'kd-glyph')
      + text(263, 97.5, 11.5, '確認する部署', 'kd-note')
      + '<path class="kd-rule" d="M244 104H338"/>'
      + text(255, 120, 12.5, '教務') + text(287, 120, 11, '/', 'kd-note') + text(299, 120, 12.5, 'IR'))
    + pop(3560,
      frame(236, 138, 110, 52, 'brand')
      + glyph('document', 245, 147, 15, 'kd-glyph')
      + text(265, 159.5, 13, '公式PDF', 'kd-brand')
      + '<path class="kd-rule" d="M244 166H338"/>'
      + text(246, 180.5, 11, '一次資料を開く', 'kd-note'))
    + tickSvg(341, 144, 4020);

  // 03 中央のあらまし時計台エンブレムから左右（教職員／AI）へ展開し、底辺の公式原本へ輪が閉じる。つなぐさんは小さく添える。
  const search = roadSvg('M148 44H124', '640 480')
    + roadSvg('M212 44H236', '940 480')
    + roadSvg('M68 120V156Q68 164 76 164H104', '1860 580', true)
    + roadSvg('M292 120V156Q292 164 284 164H256', '2080 580', true)
    + burstSvg(180, 44, 160, 780)
    + aramashiEmblem(152, 16, 1.16, 100)
    // つなぐさんは中央下に小さく添える
    + '<path class="kd-arch-soft kd-draw" d="M160 130H200" pathLength="100" data-at="2480 420"/>'
    + guide(159, 89, 1.3, '2760 1150')
    // 左翼：教職員が探す
    + pop(1020,
      frame(12, 14, 112, 106, 'ink')
      + glyph('person', 21, 24, 16, 'kd-glyph')
      + text(42, 37, 13, '教職員が探す')
      + '<path class="kd-rule" d="M21 47H115"/>'
      + '<rect class="kd-sq-brand" x="23" y="61" width="4" height="4"/>' + text(33, 67, 12.5, '年表・フィード')
      + '<path class="kd-rule" d="M21 79H115"/>'
      + '<rect class="kd-sq-brand" x="23" y="93" width="4" height="4"/>' + text(33, 99, 12.5, '横断検索 ⌘K'))
    // 右翼：AI が照会
    + pop(1320,
      frame(236, 14, 112, 106, 'ink')
      + glyph('robot', 245, 24, 16, 'kd-glyph')
      + text(266, 37, 13, 'AIが照会')
      + '<path class="kd-rule" d="M245 47H339"/>'
      + '<rect class="kd-sq-signal" x="247" y="61" width="4" height="4"/>' + text(257, 67, 12.5, 'リモート MCP')
      + '<path class="kd-rule" d="M245 79H339"/>'
      + '<rect class="kd-sq-brand" x="247" y="93" width="4" height="4"/>' + text(257, 99, 12.5, 'llms.txt'))
    // 底辺：公式原本へ戻る
    + rise(2420,
      frame(104, 144, 152, 40, 'signal')
      + text(144, 169, 13.5, '公式原本へ戻る', 'kd-change'),
      0, 10, 0)
    + tickSvg(124, 164, 2700);

  return [collect, changes, search];
}

// ── /about/ の「しくみと使い方」（PC 860×284、モバイル 360×540） ──

export const aboutLength = 6800;

/** 公開資料 → あらまし（時計台アイコン主役・つなぐさんは小さく添える） → 教職員（AI時も届け先として明示） → 原本。 */
export function aboutScene(ai: boolean, mobile: boolean): string {
  const sources: [Glyph, string][] = [['ministry', '文科省'], ['ministry', '内閣府'], ['diet', '国会']];
  const views = ai ? ['MCP', 'llms.txt', 'Atom'] : ['年表', '要点', '変化'];
  const readerTitle = ai ? '職場のAI × 教職員' : '大学教職員';
  const back = ai ? '出典URLで公式原本を確認' : '公式PDFの原本へ戻る';
  const [first, second] = ['毎日巡回', ai ? (mobile ? '照会・応答' : '照会') : '閲覧'];

  if (mobile) {
    const trio = (items: [Glyph, string][], y: number, from: number) => items.map(([icon, name], i) =>
      pop(from + i * 130,
        frame(50 + i * 97, y, 89, 32, 'ink')
        + glyph(icon, 58 + i * 97, y + 8, 15)
        + text(78 + i * 97, y + 21, 13.5, name))).join('');

    const mobileReaderBody = ai
      ? pop(3520,
          aiActor(110, 398, 0.95)
          + '<path class="kd-arch-dash" d="M132 378H198"/>'
          + '<path class="kd-arch-brand" d="M193 374 199 378 193 382"/>'
          + staffActor(224, 398, 0.95, true)
          + docSketch(248, 372)
          + '<path class="kd-arch-soft" d="M62 400H322"/>'
          + text(110, 418, 12.5, '職場のAI', 'kd-change', 'middle')
          + text(236, 418, 12.5, '教職員・学内資料', 'kd-brand', 'middle'))
      : pop(3520,
          staffActor(116, 396, 0.92, false)
          + staffActor(192, 396, 1.0, true)
          + staffActor(268, 396, 0.92, false)
          + '<path class="kd-arch-soft" d="M68 398H316"/>'
          + text(192, 418, 13.5, '教務 · IR · 企画 · 経営 · 教員', 'kd-note', 'middle'));

    return roadSvg('M192 104V140', '900 520') + roadSvg('M192 274V310', '2900 520')
      + roadSvg('M192 432V474', '4150 480', true) + roadSvg('M40 500H28Q18 500 18 490V68Q18 58 28 58H40', '5050 900', true)
      + `<g class="kd-fade" data-at="900 400">${text(204, 127, 13.5, first, 'kd-note')}</g>`
      + `<g class="kd-fade" data-at="2900 400">${text(204, 297, 13.5, second, 'kd-note')}</g>`
      // 1段目: 国の公開資料
      + rise(0, frame(40, 12, 304, 92, 'ink') + text(54, 38, 16.5, '国の公開資料') + '<path class="kd-rule" d="M52 46H332"/>') + trio(sources, 56, 200)
      // 2段目: あらまし（主役は建築線画の時計台＋背面線表、つなぐさんは小さく右下に）
      + rise(1320, frame(40, 140, 304, 134, 'brand')
        + text(186, 168, 17.5, 'あらまし', 'kd-brand')
        + '<path class="kd-arch-soft" d="M186 179H330"/>'
        + '<rect class="kd-tickmark" x="206" y="174" width="2" height="10"/><rect class="kd-tickmark" x="248" y="174" width="2" height="10"/><rect class="kd-beacon" x="306" y="173" width="2.5" height="12"/>')
      + lpCampusDraft(100, 238, 0.72, 1420, true)
      + guide(138, 229, 1.05, '2150 1100')
      + views.map((name, i) => pop(1640 + i * 130,
        `<rect class="${i === 0 && ai ? 'kd-sq-signal' : 'kd-sq-brand'}" x="188" y="${198 + i * 25}" width="4.5" height="4.5"/>`
        + text(200, 205 + i * 25, 14.5, name)
        + (i < 2 ? `<path class="kd-rule" d="M186 ${212 + i * 25}H330"/>` : ''))).join('')
      // 3段目: 教職員アクター（AI時も AI → 教職員）
      + rise(3320, frame(40, 310, 304, 122, 'ink') + text(54, 336, 16.5, readerTitle) + '<path class="kd-rule" d="M52 344H332"/>')
      + mobileReaderBody
      // 4段目: 公式原本へ戻る
      + rise(4500, frame(40, 474, 304, 52, 'signal') + text(80, 506, 16, back, 'kd-change')) + tickSvg(61, 500, 4760);
  }

  // PC 横長（860×284）
  const half = ai ? 136 : 118;
  const sourceRows = sources.map(([icon, name], i) =>
    pop(200 + i * 130,
      glyph(icon, 36, 74 + i * 36, 17)
      + text(62, 88 + i * 36, 15.5, name)
      + (i < 2 ? `<path class="kd-rule" d="M32 ${99 + i * 36}H204"/>` : ''))).join('');

  const desktopReaderBody = ai
    ? pop(3520,
        aiActor(678, 132, 0.92)
        + '<path class="kd-arch-dash" d="M700 112H742"/>'
        + '<path class="kd-arch-brand" d="M737 108 743 112 737 116"/>'
        + staffActor(768, 132, 0.92, true)
        + docSketch(792, 106)
        + '<path class="kd-arch-soft" d="M648 134H830"/>'
        + text(678, 154, 12.5, '職場のAI', 'kd-change', 'middle')
        + text(678, 171, 10.5, 'Copilot・Claude等', 'kd-note', 'middle')
        + text(782, 154, 12.5, '教職員', 'kd-brand', 'middle')
        + text(782, 171, 10.5, '学内資料と照合', 'kd-note', 'middle'))
    : pop(3520,
        staffActor(680, 130, 0.92, false)
        + staffActor(739, 130, 1.0, true)
        + staffActor(798, 130, 0.92, false)
        + '<path class="kd-arch-soft" d="M652 132H826"/>'
        + text(739, 154, 13, '教務 · IR · 企画 · 経営', '', 'middle')
        + text(739, 172, 11.5, '担当の目で原本を確認', 'kd-note', 'middle'));

  return roadSvg('M220 106H284', '900 520') + roadSvg('M574 106H634', '2900 520')
    + roadSvg(`M739 188V234Q739 244 729 244H${430 + half}`, '4150 560', true)
    + roadSvg(`M${430 - half} 244H128Q118 244 118 234V188`, '5150 700', true)
    + `<g class="kd-fade" data-at="900 400">${text(252, 94, 13.5, first, 'kd-note', 'middle')}</g>`
    + `<g class="kd-fade" data-at="2900 400">${text(604, 94, 13, second, 'kd-note', 'middle')}</g>`
    // 左: 国の公開資料
    + rise(0, frame(16, 20, 204, 168, 'ink') + text(30, 48, 17, '国の公開資料') + '<path class="kd-rule" d="M28 59H208"/>') + sourceRows
    // 中央: あらまし（主役＝時計台＋背面線表、つなぐさんは小さく右下に添える）
    + rise(1320,
      frame(284, 20, 290, 168, 'brand')
      + text(442, 48, 18.5, 'あらまし', 'kd-brand')
      + '<path class="kd-arch-soft" d="M442 62H560"/>'
      + '<rect class="kd-tickmark" x="458" y="57" width="2" height="10"/><rect class="kd-tickmark" x="488" y="57" width="2" height="10"/><rect class="kd-tickmark" x="518" y="57" width="2" height="10"/><rect class="kd-beacon" x="546" y="56" width="2.5" height="12"/>')
    // 左側の主役：LP 建築線画の大学時計台＋背面ホライズン
    + '<path class="kd-arch-dash kd-draw" d="M298 112H426" pathLength="100" data-at="1440 460"/>'
    + '<rect class="kd-tickmark kd-pop" x="310" y="107" width="2" height="10" data-pop="1660 360"/>'
    + '<rect class="kd-beacon kd-pop" x="412" y="106" width="2.5" height="12" data-pop="1820 360"/>'
    + lpCampusDraft(350, 146, 0.82, 1380, true)
    // つなぐさんは小さく添えるだけ（約 36×36）
    + guide(396, 139, 1.12, '2150 1100')
    + views.map((name, i) => pop(1640 + i * 130,
      `<rect class="${i === 0 && ai ? 'kd-sq-signal' : 'kd-sq-brand'}" x="444" y="${83 + i * 32}" width="5" height="5"/>`
      + text(458, 91 + i * 32, 15.5, name)
      + (i < 2 ? `<path class="kd-rule" d="M442 ${101 + i * 32}H560"/>` : ''))).join('')
    // 右: 大学教職員 / 職場のAI × 教職員（届け先の教職員アクターを復活！）
    + rise(3320, frame(634, 20, 210, 168, 'ink') + text(648, 48, 16.5, readerTitle) + '<path class="kd-rule" d="M646 59H832"/>')
    + desktopReaderBody
    // 下: 公式原本へ戻る
    + rise(4540, frame(430 - half, 220, half * 2, 48, 'signal') + text(470 - half, 250, 16.5, back, 'kd-change'))
    + tickSvg(452 - half, 244, 4800);
}

// ── 時計 ──────────────────────────────────────────────

/** data-at / data-move / data-pop を持つ部品を、ある時刻の姿にする関数を返す。 */
export function moveParts(root: Element): (time: number) => void {
  const curves: Record<string, [string, (t: number) => number]> = {
    at: ['--p', t => 1 - (1 - t) ** 3],
    move: ['--m', t => t * t * (3 - 2 * t)],
    pop: ['--s', t => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2],
  };
  const parts = Object.entries(curves).flatMap(([key, [name, ease]]) =>
    Array.from(root.querySelectorAll<SVGElement>(`[data-${key}]`), el => {
      const [start, length] = el.dataset[key]!.split(' ').map(Number);
      return { el, name, ease, start, length, last: NaN };
    }));
  return time => {
    for (const part of parts) {
      const t = Math.max(0, Math.min(1, (time - part.start) / part.length));
      const value = Math.round(part.ease(t) * 1000) / 1000;
      if (part.last === value) continue;
      part.last = value;
      part.el.style.setProperty(part.name, String(value));
    }
  };
}

export function motionClock(duration: number, draw: (time: number) => void, update: () => void) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let time = 0, frame = 0, previous: number | undefined;
  let visible = false, playing = true;

  function step(now: number) {
    time = Math.min(duration, time + Math.min(50, now - (previous ?? now)));
    previous = now;
    draw(time);
    if (time === duration) {
      playing = false;
      sync();
    } else frame = requestAnimationFrame(step);
  }

  function sync() {
    cancelAnimationFrame(frame);
    previous = undefined;
    if (playing && visible && !document.hidden && !reduce.matches) frame = requestAnimationFrame(step);
    update();
  }
  document.addEventListener('visibilitychange', sync);
  reduce.addEventListener('change', () => {
    draw(time);
    sync();
  });

  return {
    get reduced() { return reduce.matches; },
    get playing() { return playing && !reduce.matches; },
    get ended() { return time === duration; },
    show(value: boolean) { visible = value; sync(); },
    seek(ms: number, resume = true) {
      time = ms;
      playing = resume;
      draw(time);
      sync();
    },
    toggle() {
      if (reduce.matches) return;
      if (time === duration) time = 0;
      playing = !playing;
      draw(time);
      sync();
    },
  };
}
