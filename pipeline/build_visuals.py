#!/usr/bin/env python3
"""
src/data/dataset.json（単一ソース）から、「図解」ギャラリー向けの静的解析データ
src/data/visuals.json を生成する。

特徴:
  - 外部AI API不使用・課金ゼロ・固定シードによる完全再現（NumPyのみ使用）
  - 比較の均質性を保つため、2001年以降を通じて議題・公式配付資料タイトルが揃う
    審議会・検討会・科技審・評価委・内閣/財務省の会議を対象とする（国会会議録は別枠明記）
  - 会議体名・開催年号・資料番号などの行政メタ語を除外した純コンテンツ空間で
    TF-IDF → 45次元LSA → NMF（8群）＋ Exact Spectral t-SNE（2次元配置）を実行
  - 生成物:
      1. 語彙の時代推移（各論点の年次出現率・件数・代表会議）
      2. 議論の配置図（各会議の2次元座標・年代区分・所属クラスタ・特徴語）
      3. 語り口の変化（理念・制度 / データ・実装 / AI・デジタル の実測％推移：全審議会 & 常設5会議体）
      4. 所管を越えた近接関係（異なる所管グループ間のコサイン類似度上位ペア & 常設 vs 特命/内閣の比率推移）
"""

from __future__ import annotations

import json
import math
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    import numpy as np
except ImportError as exc:  # pragma: no cover
    print(
        "[visuals] numpy が見つかりません。`pip install numpy` を実行してから再試行してください。",
        file=sys.stderr,
    )
    raise SystemExit(1) from exc

ROOT = Path(__file__).resolve().parent.parent
DATASET_PATH = ROOT / "src" / "data" / "dataset.json"
OUT_PATH = ROOT / "src" / "data" / "visuals.json"
JST = timezone(timedelta(hours=9))

SCHEMA_VERSION = "1.1.0"

# 1. 重要政策複合語の保護辞書（最長一致で分割崩れを防ぐ）
COMPOUND_PROTECTIONS: list[tuple[str, str]] = [
    ("AI for Science", "AI_for_Science"),
    ("AI for science", "AI_for_Science"),
    ("Society 5.0", "Society5.0"),
    ("Society5.0", "Society5.0"),
    ("知の総和", "知の総和"),
    ("働き方改革", "働き方改革"),
    ("学び直し", "学び直し"),
    ("学び続ける", "学び続ける"),
    ("大学入学共通テスト", "大学入学共通テスト"),
    ("共通テスト", "大学入学共通テスト"),
    ("アクティブ・ラーニング", "アクティブラーニング"),
    ("アクティブラーニング", "アクティブラーニング"),
    ("ガバナンス・コード", "ガバナンスコード"),
    ("ガバナンスコード", "ガバナンスコード"),
    ("オープンアクセス", "オープンアクセス"),
    ("オープン・アクセス", "オープンアクセス"),
    ("オープンサイエンス", "オープンサイエンス"),
    ("生成AI", "生成AI"),
    ("生成ＡＩ", "生成AI"),
    ("エージェントAI", "エージェントAI"),
    ("教育DX", "教育DX"),
    ("大学DX", "大学DX"),
    ("校務DX", "校務DX"),
    ("デジタル・ライブラリー", "デジタルライブラリー"),
    ("デジタルライブラリー", "デジタルライブラリー"),
    ("データサイエンス", "データサイエンス"),
    ("数理・データサイエンス・AI", "数理データサイエンスAI"),
    ("ジョブ型", "ジョブ型"),
    ("リカレント教育", "リカレント教育"),
    ("リスキリング", "リスキリング"),
    ("グランドデザイン", "グランドデザイン"),
    ("三位一体の改革", "三位一体改革"),
    ("三位一体改革", "三位一体改革"),
    ("骨太の方針", "骨太の方針"),
    ("チームとしての学校", "チーム学校"),
    ("令和の日本型学校教育", "日本型学校教育"),
    ("日本型学校教育", "日本型学校教育"),
    ("地域中核・特色ある研究大学", "地域中核研究大学"),
    ("大学等における修学の支援", "修学支援"),
    ("修学支援新制度", "修学支援"),
    ("高等教育の修学支援", "修学支援"),
    ("国際卓越研究大学", "国際卓越研究大学"),
    ("指定国立大学法人", "指定国立大学"),
    ("大学ファンド", "大学ファンド"),
    ("国立大学法人化", "国立大学法人化"),
    ("運営費交付金", "運営費交付金"),
    ("私立大学等経常費補助金", "私学助成"),
    ("私学助成", "私学助成"),
    ("科学研究費助成事業", "科研費"),
    ("科学研究費補助金", "科研費"),
    ("科学研究費", "科研費"),
    ("科研費", "科研費"),
    ("大学設置基準", "大学設置基準"),
    ("大学院設置基準", "大学院設置基準"),
    ("専門職大学院設置基準", "専門職大学院設置基準"),
    ("学校法人会計基準", "学校法人会計基準"),
    ("認証評価機関", "認証評価機関"),
    ("認証評価", "認証評価"),
    ("教学マネジメント", "教学マネジメント"),
    ("全国学生調査", "全国学生調査"),
    ("教員免許更新制", "教員免許更新制"),
    ("免許状更新", "教員免許更新制"),
    ("教員免許", "教員免許"),
    ("職業実践専門課程", "職業実践専門課程"),
    ("専門職大学", "専門職大学"),
    ("専門職大学院", "専門職大学院"),
    ("法科大学院", "法科大学院"),
    ("教職大学院", "教職大学院"),
    ("高等専門学校", "高専"),
    ("高専", "高専"),
    ("専修学校", "専修学校"),
    ("専門学校", "専修学校"),
    ("教育振興基本計画", "教育振興基本計画"),
    ("科学技術・イノベーション基本計画", "科学技術基本計画"),
    ("科学技術基本計画", "科学技術基本計画"),
    ("大学院教育振興施策要綱", "大学院教育振興施策要綱"),
    ("大学入学者選抜", "大学入学者選抜"),
    ("入学者選抜", "大学入学者選抜"),
    ("高大接続", "高大接続"),
    ("大学入試", "大学入試"),
    ("規模適正化", "規模適正化"),
    ("入学定員", "入学定員"),
    ("収容定員", "収容定員"),
    ("大学病院", "大学病院"),
    ("医師養成", "医師養成"),
    ("医学教育", "医学教育"),
    ("歯学教育", "歯学教育"),
    ("薬学教育", "薬学教育"),
    ("看護学教育", "看護学教育"),
    ("人文学・社会科学", "人文学社会科学"),
    ("人文・社会科学", "人文学社会科学"),
    ("大学共同利用機関", "共同利用機関"),
    ("共同利用・共同研究拠点", "共同研究拠点"),
    ("共同利用・共同研究", "共同研究拠点"),
    ("共同研究拠点", "共同研究拠点"),
    ("研究環境基盤", "研究基盤"),
    ("研究基盤", "研究基盤"),
    ("研究力強化", "研究力強化"),
    ("博士人材", "博士人材"),
    ("博士課程", "博士課程"),
    ("若手研究者", "若手研究者"),
    ("ポストドクター", "ポスドク"),
    ("ポスドク", "ポスドク"),
    ("産学官連携", "産学連携"),
    ("産学連携", "産学連携"),
    ("スタートアップ", "スタートアップ"),
    ("知的財産", "知的財産"),
    ("私学共済", "私学共済"),
    ("資産運用", "資産運用"),
    ("施設整備", "施設整備"),
    ("中期目標・中期計画", "中期目標計画"),
    ("中期目標期間", "中期目標計画"),
    ("中期目標", "中期目標計画"),
    ("中期計画", "中期目標計画"),
    ("業務実績評価", "業務実績評価"),
    ("組織及び業務全般", "組織業務見直し"),
    ("大学改革", "大学改革"),
    ("教育改革", "教育改革"),
    ("法人経営", "大学経営"),
    ("大学経営", "大学経営"),
    ("学校法人", "学校法人"),
    ("私立大学", "私立大学"),
    ("国立大学法人", "国立大学法人"),
    ("国立大学", "国立大学"),
    ("公立大学", "公立大学"),
    ("地方創生", "地方創生"),
    ("地方大学", "地方大学"),
    ("地域大学", "地域大学"),
    ("少子化", "少子化"),
    ("18歳人口", "18歳人口"),
    ("十八歳人口", "18歳人口"),
    ("新型コロナウイルス", "新型コロナ"),
    ("コロナウイルス", "新型コロナ"),
    ("感染症", "感染症"),
    ("オンライン授業", "オンライン授業"),
    ("遠隔授業", "遠隔授業"),
    ("遠隔教育", "遠隔教育"),
    ("デジタル学習基盤", "デジタル学習基盤"),
    ("情報活用能力", "情報活用能力"),
    ("履修証明", "履修証明"),
    ("マイクロクレデンシャル", "マイクロクレデンシャル"),
    ("単位互換", "単位互換"),
    ("質保証", "質保証"),
    ("質の保証", "質保証"),
    ("質向上", "質向上"),
    ("質の向上", "質向上"),
    ("自己点検・評価", "自己点検評価"),
    ("第三者評価", "第三者評価"),
    ("大学評価", "大学評価"),
    ("教育課程等特例", "教育課程特例"),
    ("教職課程", "教職課程"),
    ("教員養成", "教員養成"),
    ("教員採用", "教員採用"),
    ("教職員集団", "教職員集団"),
    ("特別支援教育", "特別支援教育"),
    ("学習指導要領", "学習指導要領"),
    ("キャリア教育", "キャリア教育"),
    ("職業教育", "職業教育"),
    ("教養教育", "教養教育"),
    ("学士課程", "学士課程"),
    ("修士課程", "修士課程"),
    ("留学生", "留学生"),
    ("グローバル化", "グローバル"),
    ("グローバル", "グローバル"),
    ("国際化", "国際化"),
    ("国際連携", "国際連携"),
    ("教育基本法", "教育基本法"),
    ("学校教育法", "学校教育法"),
    ("国立大学法人法", "国立大学法人法"),
    ("私立学校法", "私立学校法"),
    ("教育職員免許法", "教育職員免許法"),
    ("概算要求", "概算要求"),
    ("補正予算", "補正予算"),
    ("税制改正", "税制改正"),
    ("予算案", "予算"),
    ("予算編成", "予算"),
    ("財政制度", "財政"),
    ("総人件費改革", "人件費改革"),
    ("経済安全保障", "経済安全保障"),
    ("研究セキュリティ", "研究セキュリティ"),
    ("研究インテグリティ", "研究インテグリティ"),
    ("研究不正", "研究不正"),
    ("研究倫理", "研究倫理"),
    ("ジェンダー", "ジェンダー"),
    ("ダイバーシティ", "ダイバーシティ"),
    ("女性研究者", "女性研究者"),
    ("インクルーシブ", "インクルーシブ"),
    ("見直し", "見直し"),
    ("将来構想", "将来構想"),
    ("将来像", "将来像"),
    ("未来像", "未来像"),
    ("学術研究", "学術研究"),
    ("基礎研究", "基礎研究"),
    ("科学技術", "科学技術"),
    ("イノベーション", "イノベーション"),
    ("人材育成", "人材育成"),
    ("資質能力", "資質能力"),
    ("機能強化", "機能強化"),
    ("重点化", "重点化"),
    ("効率化", "効率化"),
    ("適正化", "適正化"),
    ("再構築", "再構築"),
    ("ガバナンス", "ガバナンス"),
    ("マネジメント", "マネジメント"),
    ("ポートフォリオ", "ポートフォリオ"),
    ("コンソーシアム", "コンソーシアム"),
    ("インターンシップ", "インターンシップ"),
    ("ベンチマーク", "ベンチマーク"),
    ("エビデンス", "エビデンス"),
    ("ガイドライン", "ガイドライン"),
    ("ロードマップ", "ロードマップ"),
    ("パッケージ", "パッケージ"),
    ("プラットフォーム", "プラットフォーム"),
    ("デジタル", "デジタル"),
    ("データ", "データ"),
    ("システム", "システム"),
    ("オンライン", "オンライン"),
    ("アンケート", "アンケート"),
    ("ヒアリング", "ヒアリング"),
    ("セグメント", "セグメント"),
    ("自由討議", "自由討議"),
    ("中間報告", "中間報告"),
    ("意見交換", "意見交換"),
    ("審議経過報告", "審議経過報告"),
    ("論点整理", "論点整理"),
    ("教育再生実行会議", "教育再生実行会議"),
    ("教育未来創造会議", "教育未来創造会議"),
    ("附置研究所", "附置研究所"),
    ("学位プログラム", "学位プログラム"),
    ("学修者本位", "学修者本位"),
    ("学修成果", "学修成果"),
    ("研究費", "研究費"),
    ("競争的資金", "競争的資金"),
    ("競争的研究費", "競争的資金"),
    ("大学教育", "大学教育"),
    ("高等教育", "高等教育"),
]
COMPOUND_PROTECTIONS.sort(key=lambda x: len(x[0]), reverse=True)

META_NOISE = {
    "資料", "参考資料", "参考資料集", "提出資料", "配付資料", "配布資料", "説明資料", "会議資料", "関連資料",
    "関係資料", "議事次第", "議事要旨", "議事録", "委員名簿", "出席者名簿", "名簿", "次第", "座席表",
    "概要", "概要案", "概要等", "概要版", "ポイント", "イメージ", "抜粋", "本文", "本体", "全体版",
    "分割版", "前半", "後半", "別紙", "別添", "別表", "一覧", "続き", "見え消し版", "新旧対照表", "対比表",
    "様式", "様式例", "記入例", "記載例", "参考", "補足", "補足資料", "追加", "追加資料", "修正", "変更",
    "変更案", "変更原案", "一部改正", "改正案", "素案", "原案", "仮称", "たたき台", "骨子", "要旨", "要約版",
    "全文", "要点", "説明", "発表", "配布", "配付", "提出", "公開", "非公開", "委員提出", "事務局説明",
    "スケジュール", "日程", "今後の日程", "予定", "開催", "開催要項", "運営規則", "運営要領", "設置要綱",
    "設置規則", "検討体制", "体制", "その他", "開会", "閉会", "連絡事項", "挨拶", "選任", "選任等",
    "委員", "座長", "部会長", "会長", "主査", "分属", "リンク", "PDF", "pdf", "KB", "MB", "URL", "HP",
    "WG", "wg", "NO", "No", "no", "Vol", "vol", "for", "of", "the", "and", "in",
    "文部科学省", "文部科学大臣", "文科省", "中央教育審議会", "中教審", "大学分科会", "初等中等教育分科会",
    "生涯学習分科会", "学術分科会", "教員養成部会", "大学院部会", "研究環境基盤部会", "研究費部会",
    "質保証システム部会", "国立大学法人評価委員会", "国立大学法人分科会", "大学共同利用機関法人分科会",
    "特別部会", "特別委員会", "作業部会", "小委員会", "ワーキンググループ", "有識者会議", "調査研究協力者会議",
    "協力者会議", "検討会", "会議", "部会", "分科会", "委員会", "協議会", "懇談会", "研究会", "総会",
    "各部会", "各分科会", "審査委員会", "財務等審議専門部会", "事務局", "内閣府", "財務省", "高等教育局",
    "高等教育局主要事項", "学術審議会", "審議会", "総合科学技術", "財政制度分科会", "財政制度等審議会",
    "中央教育審議会初等中等教育分科会", "中央教育審議会委員名簿", "学術審議会総合政策特別委員会",
    "日高等教育局長通知", "日文部科学事務次官決定", "高等教育局長通知", "事務次官決定", "諮問第", "諮問理由",
    "平成", "令和", "昭和", "年度", "今年度", "来年度", "次年度", "各年度", "事業年度", "終了時",
    "今後", "新た", "当面", "現在", "現状", "状況", "動向", "推移", "事項", "項目", "内容", "関係", "関連",
    "対象", "範囲", "全体", "基本", "基本的", "総合的", "総合", "具体的", "効果的", "積極的", "意欲的",
    "急速", "一部", "必要", "対応", "取組", "取組状況", "実施", "進行", "検討", "検討状況", "検討課題",
    "議論", "整理", "審議", "審議状況", "審議結果", "審議事項", "報告", "報告書", "意見", "御意見",
    "方向性", "方針", "方策", "視点", "課題", "結果", "実績", "構築", "形成", "実現", "活用", "確保",
    "整備", "向上", "導入", "加速", "目指", "見据", "計画", "策定", "決定", "通知", "施行",
    "日本", "我が国", "全国", "時代", "社会", "新時代", "将来社会", "未来", "魅力", "両輪",
    "大学", "大学等", "教育", "研究", "機関", "法人", "団体", "分野", "課程", "業務", "組織", "運営",
    "目標", "情報", "活動", "経過", "次期", "事業", "政策", "制度", "基準", "規定", "省令", "法律",
    "設置", "申請内容", "研究及", "公開及", "法人及", "業務及", "組織及", "中期目標及",
    "議事次", "議事運営", "部会運営規則", "変更原", "認定等", "設置等", "推進等", "向上特別部会",
    "関係基礎資料集", "基礎資料集", "課程認定申請大学等数", "各委員", "記載", "国公", "文教",
    "審議経過", "実施状況", "可能性", "申請概要", "中心", "国際的", "推進", "改善", "強化",
    "大学教育", "高等教育", "高等教育機関",
}

PROCESS_AND_TONE_ONLY = {
    "答申", "答申案", "諮問", "付託", "建議", "中間", "中間報告", "中間まとめ", "最終報告",
    "審議経過報告", "論点", "論点整理", "論点例", "意見交換", "自由討議", "ヒアリング", "アンケート",
    "審査", "認定", "認可", "検証", "試行実施", "調査", "調査研究", "分析",
    "推進", "推進方策", "推進体制", "充実", "振興", "振興方策", "支援", "連携", "改善", "改善方策",
    "強化", "改革", "見直し", "適正化", "重点化", "効率化", "再構築", "機能強化",
    "将来像", "将来構想", "未来像", "中長期", "グランドデザイン", "ガイドライン", "ロードマップ",
    "パッケージ", "戦略", "指標", "エビデンス", "ベンチマーク", "省令案", "実施要領", "実施要項",
    "基本計画", "改正", "多様", "活躍",
}

PROCEDURAL_AGENDA_RE = re.compile(
    r"^(その他|開会|閉会|連絡事項|挨拶|あいさつ|大臣挨拶|開会挨拶|今後の日程|今後のスケジュール|運営規則|会議の公開|委員紹介|.*の選任.*|.*互選.*|.*分属.*)$"
)
TOKEN_RE = re.compile(r"__P\d+__|[一-龥々ヶ]{2,}|[ァ-ヴー]{2,}|[A-Za-z][A-Za-z0-9\-\.]{1,}|20[345]0")

# 図版1: 語彙の時代推移（透明・検算可能な12論点）
MATRIX_ROWS_DEF: list[tuple[str, list[str]]] = [
    ("教育基本法・将来像", ["教育基本法", "将来像", "グランドデザイン", "自由討議"]),
    ("教員免許・更新制", ["免許制度", "教員免許", "教員免許更新制", "免許状更新"]),
    ("専門職・法科大学院", ["専門職大学院", "法科大学院", "教職大学院"]),
    ("学術研究・共同利用", ["学術研究", "共同利用", "共同研究拠点", "附置研究所", "科研費"]),
    ("認証評価・質保証", ["認証評価", "質保証", "質の保証", "設置基準", "教学マネジメント"]),
    ("国立大法人・中期目標", ["国立大学法人", "中期目標", "中期計画", "運営費交付金"]),
    ("高大接続・大学入試", ["高大接続", "大学入試", "入学者選抜", "共通テスト"]),
    ("専修・リカレント", ["専修学校", "職業実践専門課程", "履修証明", "リカレント", "学び直し"]),
    ("データ・指標・パッケージ", ["データ", "指標", "ガイドライン", "ロードマップ", "パッケージ", "エビデンス", "補正予算"]),
    ("教師・働き方・専門性", ["教師", "働き方改革", "教職員集団", "チームとしての学校"]),
    ("2040・少子化・地域", ["2040", "少子化", "18歳人口", "規模適正化", "知の総和", "地域大学", "地方大学"]),
    ("AI・DX・国際卓越大", ["AI", "生成AI", "DX", "デジタル", "国際卓越研究大学", "博士人材"]),
]

# 図版3: 語り口の変化（実測％の3語彙群）
REG_DELIB = ["教育基本法", "自由討議", "中間報告", "将来像", "将来構想", "答申案", "審議経過報告", "免許制度"]
REG_IMPL = ["データ", "ガイドライン", "ロードマップ", "パッケージ", "指標", "戦略", "検証", "補正予算", "意見交換", "機能強化"]
REG_AID = ["AI", "生成AI", "DX", "デジタル", "オンライン", "データサイエンス", "ICT"]
CORE_COUNCILS = {"daigaku-bunkakai", "kyoin-yosei", "chukyo-soukai", "daigakuin", "gakujutsu-bunkakai"}

# NMF上位特徴語から動的に日本語クラスタ名を付与するルール（日次更新でクラスタ順が入れ替わっても安定）
CLUSTER_NAMING_RULES: list[tuple[set[str], str, bool]] = [
    ({"国際卓越研究大学", "アドバイザリーボード", "認定大学"}, "国際卓越大・AI×科学", True),
    ({"教員", "教職課程", "教員養成", "免許状授与", "教員免許更新制"}, "教員養成・教職・教師", False),
    ({"国立大学法人", "中期目標計画", "年度評価", "評価結果"}, "国立大法人・中期目標", False),
    ({"認証", "認証評価機関", "認証基準", "評価機構"}, "認証評価・設置基準", False),
    ({"共同研究拠点", "共同利用機関", "研究基盤"}, "共同研究拠点・基盤", False),
    ({"科学技術", "イノベーション", "科学技術基本計画", "研究力強化"}, "科学技術・CSTI・財政", False),
    ({"学術研究", "概算要求", "人文学社会科学", "科研費"}, "学術研究・科研費・人社", False),
    ({"大学院教育", "大学院", "専修学校", "質保証", "職業実践専門課程"}, "大学院・大学改革・入試", False),
]

# 図版02「直近の論点ネットワーク」用の追加複合語保護（2026年以降の主要政策語を分割崩れなく抽出）
RECENT_EXTRA_COMPOUNDS: list[tuple[str, str]] = [
    ("Univ-map", "Univ-map"),
    ("実践的AI教育", "実践的AI教育"),
    ("AX社会実装", "AX"),
    ("AI共生", "AI"),
    ("AI時代", "AI"),
    ("生成AI時代", "生成AI"),
    ("AI活用", "生成AI"),
    ("AI人材育成", "AI人材育成"),
    ("リテラシー", "リテラシー"),
    ("第5期中期目標", "中期目標計画"),
    ("第５期中期目標", "中期目標計画"),
    ("評価指標", "評価指標"),
    ("新たな評価", "新たな評価"),
    ("内部質保証", "内部質保証"),
    ("ディプロマ・ポリシー", "DP・学修目標"),
    ("ディプロマポリシー", "DP・学修目標"),
    ("DP学修目標", "DP・学修目標"),
    ("アセスメントポリシー", "学修成果"),
    ("フラッグシップ大学", "フラッグシップ大学"),
    ("社会人入職", "社会人入職"),
    ("教師不足", "教師・教員確保"),
    ("教員確保", "教師・教員確保"),
    ("教員採用", "教師・教員確保"),
    ("処遇改善", "処遇・働き方"),
    ("働き方改革", "処遇・働き方"),
    ("医師処遇", "大学病院"),
    ("基幹教員", "基幹教員"),
    ("地域プラットフォーム", "地域プラットフォーム"),
    ("審査区分表", "科研費"),
    ("積立金運用", "私学共済"),
    ("18歳中心主義", "18歳人口"),
    ("量的規模適正化", "規模適正化"),
    ("外部講座", "外部講座・単位化"),
    ("単位化", "外部講座・単位化"),
    ("単位認定", "外部講座・単位化"),
    ("通信制", "遠隔・通信制"),
    ("遠隔授業", "遠隔・通信制"),
    ("オンライン授業", "遠隔・通信制"),
    ("短期大学", "短期大学"),
    ("短大", "短期大学"),
    ("国立大学法人", "国立大学法人"),
    ("国立大学", "国立大学法人"),
    ("国立大", "国立大学法人"),
    ("私大", "私立大学"),
    ("公立大", "公立大学"),
    ("大学院教育", "大学院"),
    ("理工系転換", "理工系・高度人材"),
    ("理系転換", "理工系・高度人材"),
    ("成長分野転換", "理工系・高度人材"),
    ("大学関連質疑", "__DROP__"),
    ("検討会設置要綱", "__DROP__"),
    ("検討会運営要領", "__DROP__"),
    ("設置要綱", "__DROP__"),
    ("運営要領", "__DROP__"),
    ("公式議事録", "__DROP__"),
    ("事務局資料", "__DROP__"),
    ("一般質疑", "__DROP__"),
    ("参議院文教科学委員会", "__DROP__"),
    ("衆議院文部科学委員会", "__DROP__"),
    ("参院文教委", "__DROP__"),
    ("衆院文科委", "__DROP__"),
]

RECENT_COMPOUND_PROTECTIONS: list[tuple[str, str]] = sorted(
    RECENT_EXTRA_COMPOUNDS + COMPOUND_PROTECTIONS,
    key=lambda x: len(x[0]),
    reverse=True,
)

# 表示用の正規化ラベル（読みやすい表記へ整える）
TERM_DISPLAY_MAP: dict[str, str] = {
    "AI_for_Science": "AI for Science",
    "中期目標計画": "中期目標・計画",
    "自己点検評価": "自己点検・評価",
    "人文学社会科学": "人文・社会科学",
    "ガバナンスコード": "ガバナンス・コード",
    "数理データサイエンスAI": "数理・DS・AI",
    "教育課程特例": "教育課程特例",
    "組織業務見直し": "組織・業務見直し",
}

# 要約文・見出し・議事要旨に頻出する定型メタ語・機能語（直近ネットワーク専用ストップワード）
RECENT_STOPWORDS: set[str] = (
    META_NOISE
    | PROCESS_AND_TONE_ONLY
    | {
        "__DROP__",
        "提示", "前回", "確認", "議題", "具体化", "注目", "整理", "議論", "公表", "聴取",
        "発表資料", "関係者", "関係団体", "会議録", "開催", "予定", "想定", "方向", "素案",
        "骨子案", "まとめ", "まとめ案", "中間整理", "最終取りまとめ", "議論のまとめ",
        "審議まとめ", "答申素", "答申素案", "改正案", "施行規則", "基本方針", "規程",
        "改訂版", "現状等", "制度等", "運営要領", "設置要綱", "構成員", "質疑", "発言者",
        "デジタル庁", "財務省", "内閣府", "文科省", "国会", "衆院", "参院", "政府", "行政",
        "地域", "社会", "全国", "今後", "現在", "次期", "新た", "新規", "拡充", "確保",
        "整備", "活用", "導入", "取組", "施策", "事業", "体制", "仕組み", "観点", "背景",
        "影響", "役割", "意義", "位置付け", "位置づけ", "考え方", "枠組み", "構造", "基盤",
        "環境", "水準", "範囲", "要件", "項目", "事例", "事例発表", "先行事例", "速報",
        "速報値", "試行", "運用", "施行", "移行", "展開", "転換", "変化", "変容", "進捗",
        "進捗状況", "実態", "把握", "評価結果", "審査結果", "指定", "申請", "公募", "採択",
        "決定事項", "了承", "周知", "改定", "見込", "見込み", "達成", "数値目標", "工程表",
        "案提示", "開始", "継続", "拡大", "減少", "増加", "維持", "見据", "複数", "学生",
        "学部", "研究科", "専門", "部門", "部署", "学内", "有識者", "民間", "企業", "自治体",
        "都道府県", "学校", "学習", "学び", "発展", "教育研究", "高等教育", "大学教育",
        "制度改正", "設置基準改正", "評価", "見直し", "検討", "推進", "支援", "連携",
        "改善", "強化", "改革", "機能強化", "重点化", "効率化", "適正化", "再構築",
        "システム", "プラン", "ビジョン", "プロジェクト", "フレーム", "モデル", "グループ",
        "センター", "プログラム", "カリキュラム", "アプローチ", "マネジメント", "中核",
        "形成", "促進", "明確化", "一体", "一体的", "横断", "横断的", "総合的", "継続的",
        "具体的", "段階", "段階的", "観点", "方針案", "要綱", "要領", "細則", "規則",
        "法令", "法改正", "省令", "省令化", "条文", "根拠", "適用", "対象", "基準項目",
        "公表案", "指定案", "認定案", "審議案", "報告案", "資料集", "参考", "補足",
        "管理", "厚生年金保険給付積立金", "給付積立金", "積立金", "民間事業者", "事業者",
        "大学院関連", "関連質疑", "一般", "特別", "主要", "重要", "緊急", "本格", "最終",
        "次年度", "本年度", "今年", "来年", "昨年", "近年", "最近", "直近", "当初", "従来",
        "既存", "独自", "各大学", "全国的", "社会的", "国際的", "実践的", "多面的", "柔軟",
        "適切", "円滑", "迅速", "着実", "厳格", "透明", "客観的", "定量的", "定性的",
        "高校", "高等学校", "中学", "中学校", "小学校", "義務教育", "初等中等", "初等中等教育",
        # AI要約・前回差分・議事録案内文に出やすい記述メタ語を徹底除外
        "未公開", "前進", "一方", "新設", "行方", "直結", "前提", "今回", "億円", "万円",
        "年間", "構造化", "指摘", "共有", "確定", "事務局資料", "認定大学", "人材",
        "発言", "意見書", "議論展開", "論点提示", "主要動向", "方向提示", "次回", "初回",
        "冒頭", "後半", "前半", "全体像", "具体例", "具体策", "位置付", "位置づけ",
        "明確", "必須", "不可欠", "重要視", "重視", "強調", "懸念", "課題視", "検討中",
        "公表済", "公開済", "未公表", "未定", "未実施", "未受審", "予定案", "現行",
        "新制度", "制度設計", "制度化", "義務化", "標準化", "可視化", "高度化", "多様化",
        "活性化", "最適化", "効率化", "合理化", "簡素化", "負担軽減", "軽減", "緩和",
        "見直", "検討結果", "審議結果", "中間報告", "最終報告", "取りまとめ", "とりまとめ",
        "資料一式", "説明", "紹介", "聴取", "意見聴取", "書面", "書面開催", "ハイブリッド",
        "対面", "出席", "欠席", "委員発言", "座長一任", "了承", "確認済", "反映", "修正",
        "追加", "削除", "変更", "更新", "差し替え", "差替え", "掲載", "公開", "非公開",
        "今後検討", "引き続き", "改めて", "併せて", "踏まえ", "基づき", "通じて", "巡り",
        "関し", "対し", "向け", "伴い", "応じ", "沿い", "照らし", "見据え", "先立ち",
        "前提条件", "基本構造", "基本理念", "基本方針", "基本原則", "原則", "指針", "大綱",
        "要項", "要領", "細目", "通知", "通達", "事務連絡", "告示", "政令", "省令案",
        "予算", "予算案", "決算", "財源", "経費", "資金", "費用", "金額", "規模", "割合",
        "比率", "件数", "人数", "校数", "大学数", "数値", "目標値", "水準", "基準値",
        "年度末", "年度内", "年度以降", "年度末まで", "以降", "以前", "前後", "期間", "時期",
        "段階", "局面", "フェーズ", "プロセス", "サイクル", "ステップ", "スケジュール",
        "関係省庁", "関係機関", "関係大学", "各機関", "各法人", "各校", "現場", "実務",
        "担当", "窓口", "責任", "権限", "ガバナンス体制", "運用実態", "実施状況",
        "推進会議", "有識者会議", "調査研究", "検討状況", "審議状況", "議論状況",
        "専門的", "実践", "育成", "養成", "確保", "定着", "活躍", "参画", "協働", "共創",
        "連携強化", "機能", "役割分担", "分担", "整理案", "骨子", "素案", "原案", "成案",
        "公表項目", "評価項目", "基準項目", "対象項目", "主要事項", "重点事項", "留意点",
        "観点", "視点", "軸", "柱", "要素", "側面", "背景", "要因", "根拠", "理由",
        "成果", "効果", "課題", "問題", "懸念点", "論点", "争点", "焦点", "要点", "特徴",
        "専門性", "質向上", "学修", "学び続ける", "2030", "2033", "2035",
        "公式", "発足", "理事", "補欠選任", "設置案", "設計", "国立", "認定", "認証",
        "サービス", "体制整備", "提案", "統合", "専門職", "教育改革",
        "修正案", "利活用", "制度整備", "明示", "正式", "実務課題",
        "必要性", "方向性", "可能性", "重要性", "有効性", "実効性", "具体化", "明確化", "指名",
    }
)

# 6政策テーマの有機的コンステレーション配置（六角放射アンカー）
THEME_ZONE_ORDER: list[tuple[str, str, float, float]] = [
    ("chi-no-sowa", "大学制度改革", -0.68, -0.46),
    ("ax-generative-ai", "生成AI・DX", 0.00, -0.68),
    ("graduate-kosen", "大学院・科研費", 0.68, -0.46),
    ("quality-assurance", "質保証・評価", -0.68, 0.46),
    ("university-finance", "経営・交付金", 0.00, 0.68),
    ("faculty-staff-sd", "教職員・教職", 0.68, 0.46),
]

DIET_SPEAKERS_PARENS_RE = re.compile(r"[（(][^）)]*質疑[：:][^）)]*[）)]")
SENTENCE_SPLIT_RE = re.compile(r"(?<=[。！？])\s*")


def tokenize_recent_text(text: str, council_names: list[str], speaker_names: set[str] | None = None) -> list[str]:
    if not text:
        return []
    s = DIET_SPEAKERS_PARENS_RE.sub(" ", text)
    if speaker_names:
        for sp in speaker_names:
            if len(sp) >= 2 and sp in s:
                s = s.replace(sp, " ")
    s = re.sub(r"\(PDF[:：][^)]*\)", " ", s)
    s = re.sub(r"（PDF[:：][^）]*）", " ", s)
    s = re.sub(r"https?://\S+", " ", s)
    s = re.sub(
        r"議事次第|配付資料|配布資料|参考資料集|参考資料|提出資料|説明資料|委員名簿|出席者名簿|部会運営規則|議事運営|関係基礎資料集",
        " ",
        s,
    )
    s = re.sub(r"(?:平成|令和|昭和)[0-9０-９一二三四五六七八九十元]+年[0-9０-９一二三四五六七八九十]+月[0-9０-９一二三四五六七八九十]+日", " ", s)
    s = re.sub(r"(?:平成|令和|昭和)[0-9０-９一二三四五六七八九十元]+年(?:度)?", " ", s)
    s = re.sub(r"(?:19|20)[0-2][0-9]年(?:[0-9]+月(?:[0-9]+日)?)?(?:度)?", " ", s)
    s = re.sub(r"[0-9０-９]+月[0-9０-９]+日", " ", s)
    s = re.sub(r"第[0-9０-９一二三四五六七八九十]+(?:回|期|次|号|章|条|部|節)", " ", s)
    s = re.sub(r"(?:資料|参考資料|別紙|別添|議事|配付資料)\s*[0-9０-９\-ー−‐－_]+", " ", s)
    s = re.sub(r"(?:及び|並びに|について|に関する|における|に対する|に係る|としての|に向けた|による|として)", " ", s)
    for cname in council_names:
        if len(cname) >= 4:
            s = s.replace(cname, " ")

    placeholders: dict[str, str] = {}
    for idx, (src, dst) in enumerate(RECENT_COMPOUND_PROTECTIONS):
        if src in s:
            ph = f" __P{idx}__ "
            placeholders[f"__P{idx}__"] = dst
            s = s.replace(src, ph)

    out: list[str] = []
    for tok in TOKEN_RE.findall(s):
        if tok in placeholders:
            w = placeholders[tok]
            if w == "__DROP__":
                continue
        else:
            w = tok.strip("・-.")
            if w in RECENT_STOPWORDS:
                continue
            if re.fullmatch(r"[一-龥々ヶ]{3,}", w):
                for _ in range(2):
                    changed = False
                    for suf in ("等", "及", "案", "版", "的", "用", "別", "毎", "内", "外", "上", "下", "中", "第"):
                        if len(w) >= 4 and w.endswith(suf):
                            w = w[:-1]
                            changed = True
                            break
                    if not changed:
                        break
            wu = w.upper()
            if wu in ("AI", "AX", "DX", "FD", "SD", "IR", "ICT", "STEM", "STEAM", "OECD", "GIGA", "EBPM", "CSTI", "NIAD", "DP", "PDCA", "KPI"):
                w = wu
            if w == "DP":
                w = "DP・学修目標"
            if w in ("AI時代", "AI共生"):
                w = "AI"
            if w == "AX社会実装":
                w = "AX"
            if w in ("第5期中期目標", "中期目標計画"):
                w = "中期目標計画"
            if w in ("教員確保", "教師不足"):
                w = "教師・教員確保"
            if w in ("医師処遇", "大学病院"):
                w = "大学病院"
        if w in RECENT_STOPWORDS:
            continue
        if len(w) < 2 or w in RECENT_STOPWORDS:
            continue
        if any(w.endswith(suf) for suf in ("専門部会", "特別委員会", "協力者会議", "ワーキンググループ", "検討会議", "委員会", "分科会", "名簿", "要綱", "要領", "規則")):
            continue
        if w.isdigit() and w not in ("2030", "2040", "2050"):
            continue
        if re.fullmatch(r"[RrHhSs]\d{1,2}", w):
            continue
        out.append(w)
    return out


def pick_evidence_snippet(meeting: dict, raw_term: str, display_term: str) -> tuple[str, int]:
    """発言要旨（minutesHighlights）を最優先に、該当語を含む最も具体的な1文を返す。(snippet, is_minutes_flag)"""
    search_keys = [raw_term, display_term]
    for part in re.split(r"[・_\s]+", display_term):
        if len(part) >= 2 and part not in search_keys:
            search_keys.append(part)

    # 1. minutesHighlights（議事録由来の実質発言要旨を優先、ただし定型1行案内は後回し）
    mh_list = [s.strip() for s in (meeting.get("minutesHighlights") or []) if isinstance(s, str) and s.strip()]
    substantive_mh = [s for s in mh_list if not s.endswith("公開されています。")]
    for s in substantive_mh:
        if any(k in s for k in search_keys):
            return s[:124] + ("…" if len(s) > 124 else ""), 1

    # 2. summary / diffFromPrevious
    prose_pool: list[str] = []
    for s in (meeting.get("summary") or []):
        if isinstance(s, str) and s.strip():
            prose_pool.extend(p.strip() for p in SENTENCE_SPLIT_RE.split(s.strip()) if p.strip())
    diff = meeting.get("diffFromPrevious") or {}
    if diff.get("hasDiff"):
        for s in (diff.get("points") or []):
            if isinstance(s, str) and s.strip():
                prose_pool.extend(p.strip() for p in SENTENCE_SPLIT_RE.split(s.strip()) if p.strip())

    for s in prose_pool:
        if any(k in s for k in search_keys):
            is_min = 1 if meeting.get("minutesStatus") == "published" else 0
            return s[:124] + ("…" if len(s) > 124 else ""), is_min

    # 3. agenda / document titles containing the term
    for a in (meeting.get("agenda") or []):
        if isinstance(a, str) and a.strip() and any(k in a for k in search_keys):
            is_min = 1 if meeting.get("minutesStatus") == "published" else 0
            return f"議題：{a.strip()[:118]}", is_min
    for d in (meeting.get("documents") or []):
        title = d.get("title", "").strip() if isinstance(d, dict) else ""
        if title and any(k in title for k in search_keys):
            is_min = 1 if meeting.get("minutesStatus") == "published" else 0
            return f"配付資料：{title[:116]}", is_min

    # 4. fallback: headline (prefer concise meeting headline over unrelated highlight)
    hl = (meeting.get("headline") or "").strip()
    if hl:
        is_min = 1 if meeting.get("minutesStatus") == "published" else 0
        return hl[:124] + ("…" if len(hl) > 124 else ""), is_min
    if substantive_mh:
        s = substantive_mh[0]
        return s[:124] + ("…" if len(s) > 124 else ""), 1
    return "", 0


def layout_recent_network(
    nodes: list[dict],
    edges: list[dict],
    theme_weights: list[list[float]],
    seed: int = 2026,
) -> tuple[list[tuple[float, float]], list[dict]]:
    """有機的コンステレーション配置（テーマ引力＋共起スプリング＋円形反発＋全面正規化）。"""
    n = len(nodes)
    if n == 0:
        return [], []

    rng = np.random.default_rng(seed)
    anchors = np.array([[x, y] for _, _, x, y in THEME_ZONE_ORDER], dtype=np.float64)
    targets = np.zeros((n, 2), dtype=np.float64)
    pos = np.zeros((n, 2), dtype=np.float64)

    for i in range(n):
        w = np.array(theme_weights[i], dtype=np.float64)
        if w.sum() > 0:
            w = w / w.sum()
            dom = int(np.argmax(w))
            # 主テーマ寄りを保ちつつ、複数テーマ横断語は自然に中央寄りへ配置
            t = 0.62 * anchors[dom] + 0.38 * (w @ anchors)
        else:
            t = np.array([0.0, 0.0], dtype=np.float64)
        if nodes[i]["isBridge"]:
            t = t * 0.82
        targets[i] = t
        ang = (i * 2.399963229728653) % (2.0 * math.pi)
        rad = 0.14 + (i % 4) * 0.06
        pos[i] = t + np.array([math.cos(ang) * rad, math.sin(ang) * rad]) + rng.normal(0, 0.02, size=2)

    max_m = max(2, max(nd["meetings"] for nd in nodes))
    # 円形ノード＋下部フローティングラベルを想定した有機的反発半径
    rad_x = np.array([0.115 + 0.048 * math.sqrt(nd["meetings"] / max_m) + min(0.05, len(nd["term"]) * 0.0045) for nd in nodes], dtype=np.float64)
    rad_y = np.array([0.115 + 0.045 * math.sqrt(nd["meetings"] / max_m) for nd in nodes], dtype=np.float64)

    adj: list[list[tuple[int, float]]] = [[] for _ in range(n)]
    for e in edges:
        adj[e["s"]].append((e["t"], float(e["weight"])))
        adj[e["t"]].append((e["s"], float(e["weight"])))

    for it in range(280):
        disp = np.zeros_like(pos)
        cool = 1.0 - (it / 310.0) * 0.72

        # 1. テーマ領域への穏やかな重力
        disp += (targets - pos) * 0.055

        # 2. 共起エッジに沿った柔軟なスプリング（強い共起ほど近くへ引き寄せる）
        for i in range(n):
            for j, wt in adj[i]:
                d = pos[j] - pos[i]
                dist = math.hypot(d[0], d[1]) + 1e-6
                ideal = 0.34 - min(0.14, wt * 0.18)
                force = (dist - ideal) * 0.12 * (0.5 + wt)
                disp[i] += (d / dist) * force

        # 3. クーロン反発＋重なり防止（全面へ自然に広がる呼吸感）
        for i in range(n):
            for j in range(i + 1, n):
                dx = pos[i, 0] - pos[j, 0]
                dy = pos[i, 1] - pos[j, 1]
                dist2 = dx * dx + dy * dy + 1e-5
                dist = math.sqrt(dist2)
                # 大域的な柔らかい反発
                rep = 0.011 / (dist2 + 0.045)
                rx = (dx / dist) * rep
                ry = (dy / dist) * rep
                disp[i, 0] += rx
                disp[i, 1] += ry
                disp[j, 0] -= rx
                disp[j, 1] -= ry

                # 楕円近接ガード
                req_x = rad_x[i] + rad_x[j]
                req_y = rad_y[i] + rad_y[j]
                nx = dx / max(req_x, 1e-4)
                ny = dy / max(req_y, 1e-4)
                ndist = math.hypot(nx, ny)
                if ndist < 1.0:
                    if ndist < 1e-4:
                        nx = 1.0 if (i % 2 == 0) else -1.0
                        ny = 0.6 if (j % 2 == 0) else -0.6
                        ndist = math.hypot(nx, ny)
                    push = (1.0 - ndist) * 0.14
                    disp[i, 0] += (nx / ndist) * push
                    disp[i, 1] += (ny / ndist) * push
                    disp[j, 0] -= (nx / ndist) * push
                    disp[j, 1] -= (ny / ndist) * push

        step = np.clip(disp * cool, -0.08, 0.08)
        pos += step
        pos -= pos.mean(axis=0) * 0.25

    # 全面バランス正規化（バウンディングボックス中心合わせで上下左右の死空間を解消）
    min_xy = pos.min(axis=0)
    max_xy = pos.max(axis=0)
    pos -= (min_xy + max_xy) * 0.5
    span_x = max(1e-4, float(np.max(np.abs(pos[:, 0]))))
    span_y = max(1e-4, float(np.max(np.abs(pos[:, 1]))))
    pos[:, 0] = (pos[:, 0] / span_x) * 0.86
    pos[:, 1] = (pos[:, 1] / span_y) * 0.80

    # 最終の微調整反発パス（正規化後の過密をほぐす）
    for _ in range(45):
        for i in range(n):
            for j in range(i + 1, n):
                dx = pos[i, 0] - pos[j, 0]
                dy = pos[i, 1] - pos[j, 1]
                req_x = (rad_x[i] + rad_x[j]) * 0.88
                req_y = (rad_y[i] + rad_y[j]) * 0.88
                nx = dx / max(req_x, 1e-4)
                ny = dy / max(req_y, 1e-4)
                ndist = math.hypot(nx, ny)
                if 1e-4 < ndist < 1.0:
                    push = (1.0 - ndist) * 0.055
                    pos[i, 0] += (nx / ndist) * push
                    pos[i, 1] += (ny / ndist) * push
                    pos[j, 0] -= (nx / ndist) * push
                    pos[j, 1] -= (ny / ndist) * push
        pos[:, 0] = np.clip(pos[:, 0], -0.86, 0.86)
        pos[:, 1] = np.clip(pos[:, 1], -0.80, 0.80)

    zones = []
    for t_idx, (slug, label, ax, ay) in enumerate(THEME_ZONE_ORDER):
        members = [i for i, nd in enumerate(nodes) if nd["themeIdx"] == t_idx]
        if not members:
            continue
        cx = float(np.mean([pos[i, 0] for i in members]))
        cy = float(np.mean([pos[i, 1] for i in members]))
        zones.append({
            "themeIdx": t_idx,
            "slug": slug,
            "label": label,
            "cx": round(cx, 3),
            "cy": round(cy, 3),
            "count": len(members),
        })

    coords = [(round(float(pos[i, 0]), 3), round(float(pos[i, 1]), 3)) for i in range(n)]
    return coords, zones


def build_recent_network(ds: dict, ref_dt, all_council_strings: list[str]) -> dict:
    """図版02: 直近の論点ネットワーク（3ヶ月 / 半年、概念共起 × 会議体ブリッジ × 急上昇Log-Odds）。"""
    councils = {c["id"]: c for c in ds["councils"]}
    theme_slug_to_idx = {slug: i for i, (slug, _, _, _) in enumerate(THEME_ZONE_ORDER)}

    # 国会発言者名の簡易辞書（人名が政策概念ノードへ混ざるのを防ぐ）
    diet_speakers: set[str] = set()
    diet_raw_path = ROOT / "data" / "raw" / "diet_archive.json"
    if diet_raw_path.exists():
        try:
            diet_raw = json.loads(diet_raw_path.read_text(encoding="utf-8"))
            for dm in diet_raw.get("meetings") or []:
                for sp in dm.get("speakers") or []:
                    if isinstance(sp, str) and len(sp.strip()) >= 2:
                        diet_speakers.add(sp.strip())
        except Exception:
            pass

    # 過去ベースライン（2021〜2025年、議題＋資料タイトルで公平比較）による Log-Odds（Fightin' Words）算出準備
    hist_df: Counter = Counter()
    rec_12m_agenda_df: Counter = Counter()
    hist_docs = 0
    rec_12m_docs = 0
    cut_12m = (ref_dt - timedelta(days=365)).isoformat()
    for m in ds["meetings"]:
        dt = m.get("date") or ""
        if not dt or m.get("councilId") == "diet-mext":
            continue
        ag = [a for a in (m.get("agenda") or []) if a and not PROCEDURAL_AGENDA_RE.match(a.strip())]
        docs = [d.get("title", "") for d in (m.get("documents") or []) if isinstance(d, dict) and d.get("title")]
        toks = set(tokenize_recent_text(" ".join(ag + docs), all_council_strings))
        if not toks:
            continue
        if dt >= cut_12m:
            rec_12m_docs += 1
            rec_12m_agenda_df.update(toks)
        elif "2021-01-01" <= dt < cut_12m:
            hist_docs += 1
            hist_df.update(toks)

    n_rec_tot = max(1, sum(rec_12m_agenda_df.values()))
    n_hist_tot = max(1, sum(hist_df.values()))
    tot_all = n_rec_tot + n_hist_tot
    alpha0 = 50.0

    def compute_log_odds_z(term: str, win_df: int) -> tuple[float, bool]:
        rc = rec_12m_agenda_df.get(term, 0)
        hc = hist_df.get(term, 0)
        if rc == 0 and hc == 0:
            # 要約・議事要旨でのみ出現する新出概念（Univ-map, 要是正 等）は3件以上で急上昇扱い
            z_est = round(min(3.6, 1.5 + 0.42 * win_df), 2)
            return z_est, win_df >= 3
        if rc == 0:
            return 0.0, False
        aw = max(0.08, alpha0 * ((rc + hc) / tot_all))
        l1 = math.log((rc + aw) / max(1.0, n_rec_tot + alpha0 - rc - aw))
        l2 = math.log((hc + aw) / max(1.0, n_hist_tot + alpha0 - hc - aw))
        z = (l1 - l2) / math.sqrt(1.0 / (rc + aw) + 1.0 / (hc + aw))
        is_rising = z >= 2.25 and rc >= 3
        return round(float(z), 2), is_rising

    windows_out: dict[str, dict] = {}
    window_defs = [
        ("3m", "直近3ヶ月", 92, 2, 28),
        ("6m", "直近半年", 183, 3, 32),
    ]

    for win_key, win_label, days_back, min_df, max_nodes in window_defs:
        start_iso = (ref_dt - timedelta(days=days_back)).isoformat()
        end_iso = ref_dt.isoformat()

        win_docs = []
        for m in ds["meetings"]:
            dt = m.get("date") or ""
            if not dt or dt < start_iso or dt > end_iso:
                continue
            cid = m.get("councilId") or ""
            c = councils.get(cid)
            if not c:
                continue
            parts = []
            if m.get("headline"):
                parts.append(m["headline"])
            parts.extend(m.get("summary") or [])
            parts.extend(m.get("minutesHighlights") or [])
            if (m.get("diffFromPrevious") or {}).get("hasDiff"):
                parts.extend(m["diffFromPrevious"].get("points") or [])
            ag = [a for a in (m.get("agenda") or []) if a and not PROCEDURAL_AGENDA_RE.match(a.strip())]
            docs_t = [d.get("title", "") for d in (m.get("documents") or []) if isinstance(d, dict) and d.get("title")]
            parts.extend(ag)
            parts.extend(docs_t)

            sp_filter = diet_speakers if cid == "diet-mext" else None
            toks = set(tokenize_recent_text(" ".join(parts), all_council_strings, sp_filter))
            if not toks:
                continue
            win_docs.append({
                "m": m,
                "id": m["id"],
                "date": dt,
                "cid": cid,
                "cname": c.get("shortLabel") or c["name"],
                "gid": c.get("groupId", ""),
                "themes": [theme_slug_to_idx[s] for s in (m.get("themes") or []) if s in theme_slug_to_idx],
                "hasMinutes": m.get("minutesStatus") == "published",
                "hasDetail": bool(m.get("hasDetailedSummary")),
                "toks": toks,
            })

        win_docs.sort(key=lambda d: d["date"], reverse=True)
        df = Counter()
        term_docs: dict[str, list[dict]] = defaultdict(list)
        for d in win_docs:
            for w in d["toks"]:
                df[w] += 1
                term_docs[w].append(d)

        # 実質的な政策概念のみを選抜し、上位 max_nodes 語へ絞る（ヘアボール防止）
        candidates = []
        for w, cnt in df.items():
            if cnt < min_df:
                continue
            docs_w = term_docs[w]
            c_counts = Counter(d["cid"] for d in docs_w)
            g_set = {d["gid"] for d in docs_w if d["gid"]}
            z, is_rising = compute_log_odds_z(w, cnt)
            is_bridge = len(g_set) >= 2 and len(c_counts) >= 2
            salience = (
                cnt * 1.0
                + len(c_counts) * 0.75
                + (1.4 if is_bridge else 0.0)
                + (max(0.0, min(3.5, z)) * 0.55 if is_rising else 0.0)
            )
            candidates.append((salience, cnt, len(c_counts), w, z, is_rising, is_bridge))

        candidates.sort(key=lambda x: (-x[0], -x[1], x[3]))
        selected = candidates[:max_nodes]

        nodes = []
        theme_weights: list[list[float]] = []
        raw_terms = [x[3] for x in selected]
        term_to_idx = {w: idx for idx, w in enumerate(raw_terms)}

        for idx, (_, cnt, _, w, z, is_rising, is_bridge) in enumerate(selected):
            docs_w = term_docs[w]
            c_counts = Counter(d["cid"] for d in docs_w)
            g_set = {d["gid"] for d in docs_w if d["gid"]}
            min_cnt = sum(1 for d in docs_w if d["hasMinutes"])

            t_vec = [0.0] * len(THEME_ZONE_ORDER)
            for d in docs_w:
                if d["themes"]:
                    wt = 1.0 / len(d["themes"])
                    for ti in d["themes"]:
                        t_vec[ti] += wt
            dom_theme = int(np.argmax(t_vec)) if sum(t_vec) > 0 else 0
            theme_weights.append(t_vec)

            top_c = [
                [cid, councils[cid].get("shortLabel") or councils[cid]["name"], ccnt]
                for cid, ccnt in c_counts.most_common(5)
            ]

            display = TERM_DISPLAY_MAP.get(w, w)
            # 発言要旨つき（議事録公開済）や直近会議を優先して根拠抜粋を最大4件保持
            ranked_ev = sorted(
                docs_w,
                key=lambda d: (1 if d["hasMinutes"] and d["hasDetail"] else 0, 1 if d["hasDetail"] else 0, d["date"]),
                reverse=True,
            )
            evidence = []
            seen_ev_cids: Counter = Counter()
            for d in ranked_ev:
                if len(evidence) >= 4:
                    break
                if seen_ev_cids[d["cid"]] >= 2 and len(c_counts) >= 2:
                    continue
                seen_ev_cids[d["cid"]] += 1
                snip, is_min_flag = pick_evidence_snippet(d["m"], w, display)
                evidence.append([d["id"], d["date"], d["cname"], is_min_flag, snip])

            nodes.append({
                "id": idx,
                "term": display,
                "meetings": cnt,
                "councils": len(c_counts),
                "groups": len(g_set),
                "minutesCount": min_cnt,
                "logOddsZ": z,
                "isRising": bool(is_rising),
                "isBridge": bool(is_bridge),
                "themeIdx": dom_theme,
                "x": 0.0,
                "y": 0.0,
                "topCouncils": top_c,
                "evidence": evidence,
            })

        # 共起エッジ算出（Ochiai / コサイン類似度で高頻度バイアス・希少語爆発を両回避）
        raw_edges = []
        for i in range(len(raw_terms)):
            w1 = raw_terms[i]
            ids1 = {d["id"]: d for d in term_docs[w1]}
            for j in range(i + 1, len(raw_terms)):
                w2 = raw_terms[j]
                shared = [d for d in term_docs[w2] if d["id"] in ids1]
                co = len(shared)
                if co < 2:
                    continue
                ochiai = co / math.sqrt(df[w1] * df[w2])
                if ochiai < 0.22:
                    continue
                shared_c = {d["cid"] for d in shared}
                shared_g = {d["gid"] for d in shared if d["gid"]}
                raw_edges.append({
                    "s": i,
                    "t": j,
                    "co": co,
                    "weight": round(ochiai, 3),
                    "sharedCouncils": len(shared_c),
                    "isCrossGroup": len(shared_g) >= 2,
                    "sampleMeetings": [d["id"] for d in shared[:3]],
                    "meetingIds": [d["id"] for d in shared],
                })

        # 各ノード上位3本・全体最大48本へ剪定（Munznerの E < 4N 基準を大きく下回る見やすい密度へ）
        raw_edges.sort(key=lambda e: (-e["weight"], -e["co"], e["s"], e["t"]))
        deg: Counter = Counter()
        pruned_edges = []
        for e in raw_edges:
            if deg[e["s"]] >= 3 and deg[e["t"]] >= 3:
                continue
            if deg[e["s"]] >= 4 or deg[e["t"]] >= 4:
                continue
            pruned_edges.append(e)
            deg[e["s"]] += 1
            deg[e["t"]] += 1
            if len(pruned_edges) >= 48:
                break

        coords, zones = layout_recent_network(nodes, pruned_edges, theme_weights, seed=2026 + days_back)
        for i, (cx, cy) in enumerate(coords):
            nodes[i]["x"] = cx
            nodes[i]["y"] = cy

        windows_out[win_key] = {
            "label": win_label,
            "startDate": start_iso,
            "endDate": end_iso,
            "meetingCount": len(win_docs),
            "councilCount": len({d["cid"] for d in win_docs}),
            "minutesCount": sum(1 for d in win_docs if d["hasMinutes"]),
            "detailedCount": sum(1 for d in win_docs if d["hasDetail"]),
            "zones": zones,
            "nodes": nodes,
            "edges": pruned_edges,
        }

    # Keep metadata only for meetings used by a displayed pair, shared across both windows.
    used = {mid for win in windows_out.values() for edge in win["edges"] for mid in edge["meetingIds"]}
    return {
        "meetingLabels": {
            m["id"]: [m["date"], m["councilName"], m.get("sessionNumber"), m["councilId"], m.get("termLabel")]
            for m in ds["meetings"] if m["id"] in used
        },
        "themes": [{"slug": slug, "label": label} for slug, label, _, _ in THEME_ZONE_ORDER],
        "windows": windows_out,
    }


def clean_and_tokenize(text: str, council_names: list[str]) -> list[str]:
    if not text:
        return []
    s = text
    s = re.sub(r"\(PDF[:：][^)]*\)", " ", s)
    s = re.sub(r"（PDF[:：][^）]*）", " ", s)
    s = re.sub(r"https?://\S+", " ", s)
    s = re.sub(
        r"議事次第|配付資料|配布資料|参考資料集|参考資料|提出資料|説明資料|委員名簿|出席者名簿|部会運営規則|議事運営|関係基礎資料集|課程認定申請大学等数",
        " ",
        s,
    )
    s = re.sub(r"(?:平成|令和|昭和)[0-9０-９一二三四五六七八九十元]+年[0-9０-９一二三四五六七八九十]+月[0-9０-９一二三四五六七八九十]+日", " ", s)
    s = re.sub(r"(?:平成|令和|昭和)[0-9０-９一二三四五六七八九十元]+年(?:度)?", " ", s)
    s = re.sub(r"(?:19|20)[0-2][0-9]年(?:[0-9]+月(?:[0-9]+日)?)?(?:度)?", " ", s)
    s = re.sub(r"[0-9０-９]+月[0-9０-９]+日", " ", s)
    s = re.sub(r"第[0-9０-９一二三四五六七八九十]+(?:回|期|次|号|章|条|部|節)", " ", s)
    s = re.sub(r"(?:資料|参考資料|別紙|別添|議事|配付資料)\s*[0-9０-９\-ー−‐－_]+", " ", s)
    s = re.sub(r"(?:及び|並びに|について|に関する|における|に対する|に係る|としての|に向けた)", " ", s)
    s = re.sub(r"(?:文部科学)?(?:事務次官|高等教育局長|初等中等教育局長|科学技術・学術政策局長)(?:決定|通知)", " ", s)
    for cname in council_names:
        if len(cname) >= 4:
            s = s.replace(cname, " ")

    placeholders: dict[str, str] = {}
    for idx, (src, dst) in enumerate(COMPOUND_PROTECTIONS):
        if src in s:
            ph = f" __P{idx}__ "
            placeholders[f"__P{idx}__"] = dst
            s = s.replace(src, ph)

    out: list[str] = []
    for tok in TOKEN_RE.findall(s):
        if tok in placeholders:
            w = placeholders[tok]
        else:
            w = tok.strip("・ー-.")
            if w in META_NOISE:
                continue
            if re.fullmatch(r"[一-龥々ヶ]{3,}", w):
                for _ in range(2):
                    changed = False
                    for suf in ("等", "及", "案", "版", "的", "用", "別", "毎", "内", "外", "上", "下", "中", "第"):
                        if len(w) >= 4 and w.endswith(suf):
                            w = w[:-1]
                            changed = True
                            break
                    if not changed:
                        break
            if w in META_NOISE:
                continue
            wu = w.upper()
            if wu in (
                "AI", "DX", "FD", "SD", "IR", "ICT", "STEM", "STEAM", "OECD", "PISA",
                "GIGA", "EBPM", "CSTI", "JST", "JSPS", "GX", "SDGS", "MOOC", "CBT", "IBT", "GPA", "COE", "PDCA", "KPI",
            ):
                w = "SDGs" if wu == "SDGS" else wu
        if len(w) < 2 or w in META_NOISE:
            continue
        if any(w.endswith(suf) for suf in ("専門部会", "特別委員会", "協力者会議", "ワーキンググループ", "検討会議", "委員会名簿", "委員名簿")):
            continue
        if w.isdigit() and w not in ("2030", "2040", "2050"):
            continue
        if re.fullmatch(r"[RrHhSs]\d{1,2}", w):
            continue
        out.append(w)
    return out


def build_tfidf(docs_tokens: list[list[str]], min_df: int = 4, max_df_ratio: float = 0.42):
    n_docs = len(docs_tokens)
    df = Counter()
    for toks in docs_tokens:
        for w in set(toks):
            df[w] += 1
    max_df = int(n_docs * max_df_ratio)
    vocab = sorted(w for w, c in df.items() if min_df <= c <= max_df)
    v_idx = {w: i for i, w in enumerate(vocab)}
    idf = np.array([math.log((1.0 + n_docs) / (1.0 + df[w])) + 1.0 for w in vocab], dtype=np.float64)

    X = np.zeros((n_docs, len(vocab)), dtype=np.float64)
    for i, toks in enumerate(docs_tokens):
        c = Counter(toks)
        for w, cnt in c.items():
            j = v_idx.get(w)
            if j is not None:
                X[i, j] = (1.0 + math.log(cnt)) * idf[j]
    norms = np.linalg.norm(X, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    X /= norms
    return X, vocab


def run_nmf(X: np.ndarray, k_topics: int = 8, n_iter: int = 280, seeds=(7, 42, 101, 2026)):
    n_docs, n_vocab = X.shape
    best_err = float("inf")
    best_W, best_H = None, None
    eps = 1e-10
    for seed in seeds:
        rng = np.random.default_rng(seed)
        W = rng.uniform(0.05, 1.0, size=(n_docs, k_topics))
        H = rng.uniform(0.05, 1.0, size=(k_topics, n_vocab))
        for _ in range(n_iter):
            H *= (W.T @ X) / ((W.T @ W) @ H + eps)
            W *= (X @ H.T) / (W @ (H @ H.T) + eps)
        h_norms = np.linalg.norm(H, axis=1, keepdims=True)
        h_norms[h_norms == 0] = 1.0
        H /= h_norms
        W *= h_norms.T
        err = float(np.linalg.norm(X - W @ H, ord="fro"))
        if err < best_err:
            best_err = err
            best_W, best_H = W, H
    return best_W, best_H


def spectral_init(sim_matrix: np.ndarray, k_nn: int = 18) -> np.ndarray:
    n_docs = sim_matrix.shape[0]
    W = np.zeros((n_docs, n_docs), dtype=np.float64)
    for i in range(n_docs):
        row = sim_matrix[i].copy()
        row[i] = -1.0
        nbrs = np.argpartition(row, -k_nn)[-k_nn:]
        W[i, nbrs] = np.maximum(row[nbrs], 0.01)
    W = 0.5 * (W + W.T)
    deg = W.sum(axis=1)
    d_inv_sqrt = 1.0 / np.sqrt(np.maximum(deg, 1e-12))
    L_norm = np.eye(n_docs) - (d_inv_sqrt[:, None] * W * d_inv_sqrt[None, :])
    _, eigvecs = np.linalg.eigh(L_norm)
    coords = eigvecs[:, 1:3] * d_inv_sqrt[:, None]
    coords -= coords.mean(axis=0)
    std = coords.std(axis=0)
    std[std == 0] = 1.0
    return coords / std * 1e-2


def exact_tsne(Z: np.ndarray, perplexity: float = 35.0, n_iter: int = 460, lr: float = 180.0, seed: int = 42):
    n_docs = Z.shape[0]
    sim = np.clip(Z @ Z.T, -1.0, 1.0)
    D2 = np.maximum(2.0 * (1.0 - sim), 0.0)
    np.fill_diagonal(D2, 0.0)

    P = np.zeros((n_docs, n_docs), dtype=np.float64)
    target_H = math.log(perplexity)
    for i in range(n_docs):
        di = D2[i]
        lo, hi = 1e-4, 1e4
        beta = 1.0
        for _ in range(45):
            p = np.exp(-di * beta)
            p[i] = 0.0
            s = p.sum()
            if s < 1e-12:
                hi = beta
                beta = 0.5 * (lo + hi)
                continue
            p /= s
            H = -np.sum(p * np.log(np.maximum(p, 1e-15)))
            if abs(H - target_H) < 1e-4:
                break
            if H > target_H:
                lo = beta
                beta = 2.0 * beta if hi == 1e4 else 0.5 * (lo + hi)
            else:
                hi = beta
                beta = 0.5 * (lo + hi)
        P[i] = p

    P = np.maximum((P + P.T) / (2.0 * n_docs), 1e-12)
    rng = np.random.default_rng(seed)
    Y = spectral_init(sim, k_nn=18) + rng.normal(0, 1e-4, size=(n_docs, 2))
    iY = np.zeros_like(Y)
    gains = np.ones_like(Y)

    P_exag = P * 4.0
    for it in range(n_iter):
        P_cur = P_exag if it < 110 else P
        sum_Y = np.sum(Y * Y, axis=1)
        num = 1.0 / (1.0 + np.maximum(sum_Y[:, None] + sum_Y[None, :] - 2.0 * (Y @ Y.T), 0.0))
        np.fill_diagonal(num, 0.0)
        Q = np.maximum(num / np.maximum(num.sum(), 1e-12), 1e-12)
        PQ = (P_cur - Q) * num
        dY = 4.0 * (PQ.sum(axis=1, keepdims=True) * Y - PQ @ Y)

        momentum = 0.5 if it < 130 else 0.8
        same_sign = (dY > 0) == (iY > 0)
        gains = np.where(same_sign, np.maximum(gains * 0.8, 0.01), gains + 0.2)
        iY = momentum * iY - lr * (gains * dY)
        Y += iY
        Y -= Y.mean(axis=0)

    lo = np.percentile(Y, 0.5, axis=0)
    hi = np.percentile(Y, 99.5, axis=0)
    span = np.maximum(hi - lo, 1e-6)
    Yn = np.clip(2.0 * (Y - lo) / span - 1.0, -1.03, 1.03)

    # Trustworthiness (k=15)
    k = 15
    D_high = D2.copy()
    sY = np.sum(Yn * Yn, axis=1)
    D_low = np.maximum(sY[:, None] + sY[None, :] - 2.0 * (Yn @ Yn.T), 0.0)
    np.fill_diagonal(D_high, np.inf)
    np.fill_diagonal(D_low, np.inf)
    high_ranks = np.argsort(np.argsort(D_high, axis=1), axis=1)
    low_knn = np.argsort(D_low, axis=1)[:, :k]
    penalty = sum(float(np.sum(np.maximum(high_ranks[i, low_knn[i]] - k, 0))) for i in range(n_docs))
    trust = 1.0 - (2.0 / (n_docs * k * (2 * n_docs - 3 * k - 1))) * penalty
    return Yn, float(trust)


def name_cluster(top_words: list[str], used: set[str]) -> tuple[str, bool]:
    wset = set(top_words[:8])
    best_name = ""
    best_score = 0
    best_recent = False
    for keys, label, is_recent in CLUSTER_NAMING_RULES:
        if label in used:
            continue
        score = len(wset & keys)
        if score > best_score:
            best_score = score
            best_name = label
            best_recent = is_recent
    if best_name:
        used.add(best_name)
        return best_name, best_recent
    fallback = "・".join(top_words[:2])
    used.add(fallback)
    return fallback, False


def main() -> None:
    if not DATASET_PATH.exists():
        print(f"[visuals] dataset.json が見つかりません: {DATASET_PATH}", file=sys.stderr)
        sys.exit(1)

    ds = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    # 語彙推移等は2001年以降の会議を比較する。旧審議会の答申・報告は見取り図で別に扱う。
    ds["councils"] = [c for c in ds["councils"] if c["groupId"] != "historical"]
    ds["councilGroups"] = [g for g in ds["councilGroups"] if g["id"] != "historical"]
    councils = {c["id"]: c for c in ds["councils"]}
    ds["meetings"] = [m for m in ds["meetings"] if m["councilId"] in councils]
    groups = {g["id"]: g for g in ds["councilGroups"]}
    group_order = [g["id"] for g in ds["councilGroups"]]
    group_idx_map = {gid: i for i, gid in enumerate(group_order)}

    all_council_strings = sorted(
        {c[k] for c in ds["councils"] for k in ("fullName", "name", "shortLabel") if c.get(k)},
        key=len,
        reverse=True,
    )

    records = []
    skipped_diet = 0
    skipped_empty = 0
    for m in ds["meetings"]:
        c = councils[m["councilId"]]
        gid = c["groupId"]
        if gid == "diet":
            skipped_diet += 1
            continue
        if not m.get("date"):
            skipped_empty += 1
            continue
        ag = [a for a in (m.get("agenda") or []) if a and not PROCEDURAL_AGENDA_RE.match(a.strip())]
        docs = [d.get("title", "") for d in (m.get("documents") or []) if isinstance(d, dict) and d.get("title")]
        raw_combined = (" ".join(ag) + " " + " ".join(docs)).strip()
        weighted_text = (" ".join(ag) + " " + " ".join(ag) + " " + " ".join(docs)).strip()
        all_toks = clean_and_tokenize(weighted_text, all_council_strings)
        content_toks = [t for t in all_toks if t not in PROCESS_AND_TONE_ONLY]
        if len(content_toks) < 2 and len(all_toks) < 3:
            skipped_empty += 1
            continue
        if len(content_toks) < 2:
            content_toks = all_toks
        records.append({
            "id": m["id"],
            "date": m["date"],
            "year": int(m["date"][:4]),
            "councilId": m["councilId"],
            "council": c.get("shortLabel") or c["name"],
            "groupId": gid,
            "groupIdx": group_idx_map[gid],
            "headline": (m.get("headline") or "")[:58],
            "raw": raw_combined,
            "contentTokens": content_toks,
        })

    n_docs = len(records)
    min_year = min(r["year"] for r in records)
    max_year = max(r["year"] for r in records)
    years = list(range(min_year, max_year + 1))
    y_to_idx = {y: i for i, y in enumerate(years)}

    # 1. Pure-Content TF-IDF -> 45D LSA -> NMF(8) & Exact t-SNE
    Xc, vocab_c = build_tfidf([r["contentTokens"] for r in records], min_df=4, max_df_ratio=0.42)
    Uc, Sc, _ = np.linalg.svd(Xc, full_matrices=False)
    k_lsa = min(45, Uc.shape[1])
    Zc = Uc[:, :k_lsa] * Sc[:k_lsa]
    Zc /= np.maximum(np.linalg.norm(Zc, axis=1, keepdims=True), 1e-12)

    k_topics = 8
    W_nmf, H_nmf = run_nmf(Xc, k_topics=k_topics, n_iter=280, seeds=(7, 42, 101, 2026))
    W_prop = W_nmf / np.maximum(W_nmf.sum(axis=1, keepdims=True), 1e-12)
    primary_topic = np.argmax(W_prop, axis=1)

    Y2, trust = exact_tsne(Zc, perplexity=35.0, n_iter=460, lr=180.0, seed=42)

    # 2. 図版1: 語彙の時代推移（12論点 × 年次出現率）
    yr_totals = [0] * len(years)
    yr_core_totals = [0] * len(years)
    for r in records:
        yi = y_to_idx[r["year"]]
        yr_totals[yi] += 1
        if r["councilId"] in CORE_COUNCILS:
            yr_core_totals[yi] += 1

    matrix_rows = []
    for name, kws in MATRIX_ROWS_DEF:
        counts = [0] * len(years)
        sample_ids = [""] * len(years)
        sample_labels = [""] * len(years)
        hit_years = []
        for r in records:
            if any(k in r["raw"] for k in kws):
                yi = y_to_idx[r["year"]]
                counts[yi] += 1
                hit_years.append(r["year"])
                if not sample_ids[yi]:
                    sample_ids[yi] = r["id"]
                    sample_labels[yi] = f"{r['council']}：{r['headline']}"
        rates = [round(counts[i] / max(1, yr_totals[i]) * 100, 1) for i in range(len(years))]
        mean_y = round(float(np.mean(hit_years)), 1) if hit_years else float(max_year)
        matrix_rows.append({
            "name": name,
            "kws": "・".join(kws[:4]),
            "total": sum(counts),
            "meanYear": mean_y,
            "isRecent": mean_y >= 2020.5,
            "counts": counts,
            "rates": rates,
            "sampleIds": sample_ids,
            "samples": sample_labels,
        })
    matrix_rows.sort(key=lambda row: row["meanYear"])

    # 3. 図版2: 議論の配置図（1点=1会議、年代階調＋破線クラスタ）
    c_ids = sorted({r["councilId"] for r in records})
    c_id_to_idx = {cid: i for i, cid in enumerate(c_ids)}
    c_meta = [[cid, councils[cid].get("shortLabel") or councils[cid]["name"], group_idx_map[councils[cid]["groupId"]]] for cid in c_ids]

    def era_band(yr: int) -> int:
        if yr <= 2008: return 0
        if yr <= 2015: return 1
        if yr <= 2020: return 2
        if yr <= 2023: return 3
        return 4

    used_names: set[str] = set()
    clusters = []
    for k in range(k_topics):
        top_j = np.argsort(H_nmf[k])[::-1][:10]
        top_words = [vocab_c[j] for j in top_j]
        cname, is_emerging = name_cluster(top_words, used_names)
        idxs = [i for i in range(n_docs) if int(primary_topic[i]) == k]
        if not idxs:
            continue
        xs = Y2[idxs, 0]
        ys = Y2[idxs, 1]
        avg_y = round(float(np.mean([records[i]["year"] for i in idxs])), 1)
        clusters.append({
            "id": k,
            "name": cname,
            "isEmerging": is_emerging or avg_y >= 2023.0,
            "count": len(idxs),
            "avgYear": avg_y,
            "topWords": top_words[:6],
            "mx": round(float(np.median(xs)), 3),
            "my": round(float(np.median(ys)), 3),
            "x0": round(float(np.percentile(xs, 12)), 3),
            "x1": round(float(np.percentile(xs, 88)), 3),
            "y0": round(float(np.percentile(ys, 12)), 3),
            "y1": round(float(np.percentile(ys, 88)), 3),
        })

    # [x, y, year, eraBand, topic, cIdx, groupIdx, id, date, headline, kws]
    points = []
    for i, r in enumerate(records):
        row_vec = Xc[i]
        top_j = np.argsort(row_vec)[::-1][:4]
        kws = "・".join(vocab_c[j] for j in top_j if row_vec[j] > 0)
        points.append([
            round(float(Y2[i, 0]), 3),
            round(float(Y2[i, 1]), 3),
            r["year"],
            era_band(r["year"]),
            int(primary_topic[i]),
            c_id_to_idx[r["councilId"]],
            r["groupIdx"],
            r["id"],
            r["date"],
            r["headline"],
            kws,
        ])

    # 4. 図版3: 語り口の変化（実測％：全審議会 & 常設5会議体）
    yearly_reg = []
    for yr in years:
        sub = [r for r in records if r["year"] == yr]
        csub = [r for r in sub if r["councilId"] in CORE_COUNCILS]
        n = max(1, len(sub))
        cn = max(1, len(csub))
        yearly_reg.append({
            "y": yr,
            "n": len(sub),
            "cn": len(csub),
            "all": [
                round(sum(1 for r in sub if any(k in r["raw"] for k in REG_DELIB)) / n * 100, 1),
                round(sum(1 for r in sub if any(k in r["raw"] for k in REG_IMPL)) / n * 100, 1),
                round(sum(1 for r in sub if any(k in r["raw"] for k in REG_AID)) / n * 100, 1),
            ],
            "core": [
                round(sum(1 for r in csub if any(k in r["raw"] for k in REG_DELIB)) / cn * 100, 1),
                round(sum(1 for r in csub if any(k in r["raw"] for k in REG_IMPL)) / cn * 100, 1),
                round(sum(1 for r in csub if any(k in r["raw"] for k in REG_AID)) / cn * 100, 1),
            ],
        })

    # 5. 図版4: 所管を越えた近接関係（純コンテンツ45Dコサイン類似度） & 常設 vs 特命/内閣の比率推移
    council_centroids: dict[str, np.ndarray] = {}
    council_groups: dict[str, str] = {}
    c_counts = Counter(r["councilId"] for r in records)
    for cid, cnt in c_counts.items():
        if cnt >= 5:
            idxs = [i for i, r in enumerate(records) if r["councilId"] == cid]
            v = Zc[idxs].mean(axis=0)
            v /= np.maximum(np.linalg.norm(v), 1e-12)
            council_centroids[cid] = v
            council_groups[cid] = records[idxs[0]]["groupId"]

    cross_pairs = []
    sorted_cids = sorted(council_centroids.keys())
    for i in range(len(sorted_cids)):
        for j in range(i + 1, len(sorted_cids)):
            c1, c2 = sorted_cids[i], sorted_cids[j]
            if council_groups[c1] != council_groups[c2]:
                sim = float(council_centroids[c1] @ council_centroids[c2])
                cross_pairs.append((sim, c1, c2))
    cross_pairs.sort(reverse=True)

    twins = [
        {
            "sim": round(sim, 3),
            "c1Id": c1,
            "c1": councils[c1].get("shortLabel") or councils[c1]["name"],
            "g1": groups[council_groups[c1]]["name"],
            "c2Id": c2,
            "c2": councils[c2].get("shortLabel") or councils[c2]["name"],
            "g2": groups[council_groups[c2]]["name"],
        }
        for sim, c1, c2 in cross_pairs[:10]
    ]

    eras_def = [
        ("2001–05", 2001, 2005),
        ("2006–10", 2006, 2010),
        ("2011–15", 2011, 2015),
        ("2016–20", 2016, 2020),
        ("2021–23", 2021, 2023),
        (f"2024–{max_year % 100:02d}", 2024, max_year),
    ]
    era_composition = []
    for label, y0, y1 in eras_def:
        sub = [r for r in records if y0 <= r["year"] <= y1]
        n = max(1, len(sub))
        core_n = sum(1 for r in sub if r["councilId"] in CORE_COUNCILS)
        panel_cab_n = sum(1 for r in sub if r["groupId"] in ("mext-panels", "cabinet"))
        other_n = len(sub) - core_n - panel_cab_n
        era_composition.append({
            "label": label,
            "total": len(sub),
            "corePct": round(core_n / n * 100, 1),
            "otherPct": round(other_n / n * 100, 1),
            "panelCabinetPct": round(panel_cab_n / n * 100, 1),
        })

    # Plate 05: 最近の会議開催ペース・所管別ボリューム・サイト更新ログ
    from datetime import timedelta
    collected_at_str = ds.get("collectedAt", "")
    ref_day_str = collected_at_str[:10] if len(collected_at_str) >= 10 else str(max_year) + "-12-06"
    try:
        ref_dt = datetime.strptime(ref_day_str, "%Y-%m-%d").date()
    except ValueError:
        ref_dt = datetime.now(JST).date()

    latest_year_str = str(max_year)
    council_to_group = {c["id"]: c.get("groupId", "") for c in ds["councils"]}
    group_name_by_id = {g["id"]: g["name"] for g in ds["councilGroups"]}

    cur_monday = ref_dt - timedelta(days=ref_dt.weekday())
    weekly_4 = []
    for w_back in range(3, -1, -1):
        w_start = cur_monday - timedelta(weeks=w_back)
        w_end = w_start + timedelta(days=6)
        s_iso = w_start.isoformat()
        e_iso = w_end.isoformat()
        w_items = [
            m for m in ds["meetings"]
            if (m.get("date") or "") >= s_iso and (m.get("date") or "") <= e_iso
        ]
        w_items.sort(key=lambda x: (x.get("date") or "", x.get("councilName") or ""), reverse=True)
        label = f"{w_start.month}/{w_start.day:02d} 〜 {w_end.month}/{w_end.day:02d}"
        weekly_4.append({
            "start": s_iso,
            "end": e_iso,
            "label": label,
            "meetingCount": len(w_items),
            "meetings": [
                {
                    "id": x["id"],
                    "council": x["councilName"],
                    "groupId": council_to_group.get(x.get("councilId", ""), ""),
                    "groupName": group_name_by_id.get(council_to_group.get(x.get("councilId", ""), ""), ""),
                    "headline": x["headline"],
                    "date": x["date"],
                }
                for x in w_items[:12]
            ],
        })

    group_cov = []
    for g in ds["councilGroups"]:
        g_yr = [
            m for m in ds["meetings"]
            if (m.get("date") or "").startswith(latest_year_str) and council_to_group.get(m.get("councilId", "")) == g["id"]
        ]
        g_det = sum(1 for m in g_yr if m.get("hasDetailedSummary"))
        group_cov.append({
            "id": g["id"],
            "name": g["name"],
            "total": len(g_yr),
            "detailed": g_det,
            "pct": round(g_det / len(g_yr) * 100, 1) if g_yr else 0.0,
        })

    ru = ds.get("recentUpdates") or {}
    updates_viz = {
        "collectedAt": collected_at_str,
        "latestEnrichedAt": ru.get("latestEnrichedAt", ""),
        "totalMeetings": len(ds["meetings"]),
        "totalDetailed": sum(bool(m.get("hasDetailedSummary")) for m in ds["meetings"]),
        "coverage": ru.get("coverage", {"year": latest_year_str, "total": 0, "detailed": 0, "pct": 0.0}),
        "weekly4": weekly_4,
        "groupCoverage": group_cov,
        "days": ru.get("days", []),
    }

    recent_network = build_recent_network(ds, ref_dt, all_council_strings)

    payload = {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": datetime.now(JST).isoformat(timespec="seconds"),
        "collectedAt": collected_at_str,
        "meta": {
            "totalMeetings": len(ds["meetings"]),
            "vectorizedMeetings": n_docs,
            "coreMeetings": sum(yr_core_totals),
            "dietSeparated": skipped_diet,
            "emptySeparated": skipped_empty,
            "minYear": min_year,
            "maxYear": max_year,
            "vocabSize": len(vocab_c),
            "lsaDims": k_lsa,
            "tsneTrustworthiness": round(trust, 4),
        },
        "groups": [{"id": g["id"], "name": g["name"]} for g in ds["councilGroups"]],
        "councils": c_meta,
        "years": years,
        "yrTotals": yr_totals,
        "matrixRows": matrix_rows,
        "clusters": clusters,
        "points": points,
        "yearlyReg": yearly_reg,
        "regWords": {
            "delib": "・".join(REG_DELIB[:6]),
            "impl": "・".join(REG_IMPL[:6]),
            "aid": "・".join(REG_AID[:5]),
        },
        "twins": twins,
        "eraComposition": era_composition,
        "updates": updates_viz,
        "recentNetwork": recent_network,
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = OUT_PATH.stat().st_size / 1024
    print(
        f"[visuals] Generated {OUT_PATH.relative_to(ROOT)} ({size_kb:.1f} KB): "
        f"{n_docs} meetings (diet={skipped_diet} separated, empty={skipped_empty}), "
        f"vocab={len(vocab_c)}, trust={trust:.4f}, twins={len(twins)}"
    )


if __name__ == "__main__":
    main()
