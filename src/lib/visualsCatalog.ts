/**
 * 図解ギャラリーの単一正本カタログ（連番・スラッグ・旧ID互換・メタ情報）
 *
 * 棚カード・各図版見出し・下部ミニドック・URLルーティング・本文中の相互参照を
 * すべてここから生成し、番号ズレやリンク切れを構造的に防ぐ。
 */

import type { BlueprintThumbKind } from './visualsBlueprintThumb';

export interface VisualPlateDef {
  num: string;
  slug: string;
  plateId: string;
  legacyPlateId: string;
  thumb: BlueprintThumbKind;
  title: string;
  desc: string;
  seoDescription: string;
  requiresArchiveMap?: boolean;
}

export const VISUAL_PLATES: readonly VisualPlateDef[] = [
  {
    num: '01',
    slug: 'recent-activity',
    plateId: 'vg-plate-recent-activity',
    legacyPlateId: 'vg-plate-5',
    thumb: 'updates',
    title: '最近の動きと更新履歴',
    desc: '直近4週の開催ペースとログ',
    seoDescription:
      '直近4週間の高等教育政策会議の開催ペース、所管別ボリューム、およびサイト側の解説追加ログを一望できる図解。',
  },
  {
    num: '02',
    slug: 'recent-network',
    plateId: 'vg-plate-recent-network',
    legacyPlateId: 'vg-plate-6',
    thumb: 'network',
    title: '直近の論点ネットワーク',
    desc: '発言・論点の共起と会議体横断',
    seoDescription:
      '直近3ヶ月・半年の審議会・検討会・国会の議論から、共起する政策キーワード・所管を跨ぐハブ論点・過去5年比で急上昇した論点の関係性を可視化したネットワーク図解。',
  },
  {
    num: '03',
    slug: 'archive-map',
    plateId: 'vg-plate-archive-map',
    legacyPlateId: 'vg-plate-0',
    thumb: 'archive',
    title: '収録データの見取り図',
    desc: '年別・所管別・テーマ別・出典',
    seoDescription:
      '1953〜2000年の歴史答申等と2001年以降の会議を、年別推移・所管別・テーマ別・出典と鮮度の4視点で組み替えて見渡せるデータ見取り図。',
    requiresArchiveMap: true,
  },
  {
    num: '04',
    slug: 'vocabulary-shift',
    plateId: 'vg-plate-vocabulary-shift',
    legacyPlateId: 'vg-plate-1',
    thumb: 'matrix',
    title: '語彙の時代推移',
    desc: '26年間の12主要論点',
    seoDescription:
      '2001年から最新年まで26年間の高等教育政策における12主要論点の出現率推移を、古い順のボクセル年表で可視化した図解。',
  },
  {
    num: '05',
    slug: 'discussion-map',
    plateId: 'vg-plate-discussion-map',
    legacyPlateId: 'vg-plate-2',
    thumb: 'scatter',
    title: '議論の配置図',
    desc: '全会議のトピック分布',
    seoDescription:
      '会議体名と年号を除き、議題と配付資料タイトルの類似度だけで全審議会を2次元配置した政策トピックマップ。',
  },
  {
    num: '06',
    slug: 'discourse-register',
    plateId: 'vg-plate-discourse-register',
    legacyPlateId: 'vg-plate-3',
    thumb: 'register',
    title: '語り口の変化',
    desc: '審議語・実装語の推移',
    seoDescription:
      '高等教育政策の語り口が「理念・制度」から「データ・実装」「AI・デジタル」へ移行してきた軌跡を年次実測割合で追う図解。',
  },
  {
    num: '07',
    slug: 'cross-jurisdiction',
    plateId: 'vg-plate-cross-jurisdiction',
    legacyPlateId: 'vg-plate-4',
    thumb: 'twins',
    title: '所管横断の近接関係と会議構成',
    desc: '類似会議と構成比の推移',
    seoDescription:
      '所管が異なるにもかかわらず議論内容が近い会議体のペアと、常設会議体・特命検討会・内閣等の時代別構成比を並べて確認する図解。',
  },
] as const;

export const DEFAULT_VISUAL_SLUG = VISUAL_PLATES[0].slug;

export function getActiveVisualPlates(hasArchiveMap: boolean): VisualPlateDef[] {
  const filtered = hasArchiveMap ? [...VISUAL_PLATES] : VISUAL_PLATES.filter((p) => !p.requiresArchiveMap);
  return filtered.map((p, idx) => ({
    ...p,
    num: String(idx + 1).padStart(2, '0'),
  }));
}

export function findVisualPlate(
  key?: string | null,
  plates: readonly VisualPlateDef[] = VISUAL_PLATES,
): VisualPlateDef | null {
  if (!key) return null;
  const norm = key.trim().replace(/^#/, '').replace(/^\/+|\/+$/g, '');
  if (!norm) return null;
  const paddedNum = /^\d{1,2}$/.test(norm) ? norm.padStart(2, '0') : '';
  return (
    plates.find(
      (p) =>
        p.slug === norm ||
        p.plateId === norm ||
        p.legacyPlateId === norm ||
        (paddedNum && p.num === paddedNum),
    ) || null
  );
}

export function visualPlateUrl(slug: string, basePrefix = '/'): string {
  const b = basePrefix.endsWith('/') ? basePrefix : `${basePrefix}/`;
  return `${b}visuals/${slug}/`;
}
