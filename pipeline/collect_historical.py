#!/usr/bin/env python3
"""省庁再編前の旧4審議会の答申・報告等を手動で再取得する。日次収集では実行しない。"""

from __future__ import annotations

import html
import json
import re
import sys
import time
import urllib.error
import urllib.parse
from datetime import date
from pathlib import Path

from collect_warp import fetch_html, fetch_warp_inner, parse_japanese_date, to_canonical_warp_url

PID = "11293659"
BASE = f"https://warp.ndl.go.jp/info:ndljp/pid/{PID}/www.mext.go.jp/b_menu/shingi/"
INDEX = BASE + "toushin.htm"
OUT = Path(__file__).resolve().parents[1] / "data/raw/historical_archive.json"

COUNCIL_PATHS = {
    "old_chukyo/old_chukyo_index": "old-chukyo",
    "old_chukyo/old_daigaku_index": "old-daigaku",
    "old_chukyo/old_shokuin_index": "old-shokuin",
    "old_gijyutu/gakujyutu_index": "old-gakujutsu",
}

# 本文が年月のみの2件。WARP一覧の月初日を使わず、文科省の後続資料が明記した答申日を補う。
REPORT_DATES = {
    # https://www.mext.go.jp/content/1417876_007.pdf#page=3
    "1315369": ("平成9年7月", "平成9年7月28日"),
    # https://www.mext.go.jp/b_menu/shingi/gijyutu/gijyutu4/toushin/1247118.htm
    "1314989": ("平成11年6月", "平成11年6月29日"),
}

# 要旨・中間報告・諮問・談話・参考資料を混ぜないよう、一覧の文書IDで選定。
# 旧HTMLには見出しタグのない目次や諮問の併載もある。本文中の小見出し・語句を照合して抜粋する。
SECTIONS = {
    # 旧・中央教育審議会（第1回〜第29回答申・1996〜2000年答申／報告／審議のまとめ：計36件）
    "1309413": ["学校制度", "教育委員会制度", "教員"],
    "1309416": ["社会科の改善に関する答申", "基本的人権の尊重を中心とする民主的道徳"],
    "1309420": ["教員の政治的中立性維持", "国家公務員法または地方公務員法"],
    "1309422": ["進学課程2年", "専門課程4年", "医学および歯学の教育"],
    "1309425": ["教員の給与問題", "第2特別委員会主査報告"],
    "1309426": ["大学入学試験の方法", "大学入学者選抜の基本方針", "短期大学の制度"],
    "1309428": ["特殊教育", "へき地教育"],
    "1309429": ["小学校児童に、ひらがなから教えること"],
    "1309458": ["財政に関するもの", "行政に関するもの"],
    "1309459": ["検定について", "採択について", "発行・供給について", "価格について"],
    "1309460": ["留学生の受入れおよび派遣", "研究者の受入れおよび派遣", "学術文献・資料等の交流", "東南アジア地域における教育・学術・文化に対する協力", "人物交流等のための中央機関の設置"],
    "1309461": ["学校統合の基本方針について", "学校統合の基準について", "学校統合に対する助成について"],
    "1309463": ["趣旨", "目的", "名称", "修業年限", "教育内容", "4年制大学等との関連"],
    "1309464": ["大学の学部、大学院および附置研究所における科学技術教育について", "科学技術者養成の計画について", "教育・研究の施設・設備および経費について"],
    "1309465": ["各種勤労青少年教育機関の改善", "各種勤労青少年教育機関相互の関連", "勤労青少年教育に対する社会の協力理解"],
    "1309468": ["教員養成の基本方針", "教員養成を目的とする大学における養成", "一般の大学における養成", "教員資格の付与", "現職教育"],
    "1309469": ["事業の目標および方法", "事業の内容", "事業の実施体制"],
    "1309471": ["養護学校、特殊学級の設置について", "就学の奨励について", "教職員の養成について", "教員の待遇改善について"],
    "1309479": ["大学の目的・性格について", "大学の設置および組織編成について", "大学の管理運営について", "学生の厚生補導について", "大学の入学試験について", "大学の財政について"],
    "1309489": ["後期中等教育の理念", "後期中等教育のあり方", "後期中等教育の拡充整備に伴う諸問題", "期待される人間像"],
    "1309491": ["大学紛争の要因とこの答申の課題", "大学問題の解決について関係者に期待するもの", "大学における意思決定とその執行", "大学における学生の地位と役割", "当面する大学紛争の終結に関する大学と政府の責任"],
    "1309492": ["学校教育の改革に関する基本構想", "初等・中等教育の改革に関する基本構想", "高等教育の改革に関する基本構想", "高等教育の多様化", "教育組織と研究組織の機能的な分離", "長期教育計画の策定と推進の必要性"],
    "1309532": ["教育・学術・文化における国際交流の目標及び基本的考え方", "教育・学術・文化における国際交流振興のための重点施策", "教育の国際交流"],
    "1309536": ["教員の養成", "教育実習", "教員の採用、研修"],
    "1309548": ["基本的な考え方", "文化行政の視点及び施策"],
    "1309550": ["我が国における生涯教育の意義", "我が国の生涯教育に関する状況と今後の課題", "成人するまでの教育", "成人期の教育", "高齢期の教育"],
    "1309558": ["教科書の著作・編集", "教科書の検定", "教科書の採択", "教科書の研究・評価", "義務教育教科書の無償給与"],
    "1309571": ["生涯学習の基盤整備の必要性", "生涯学習の基盤整備のための施策"],
    "1309574": ["改革の背景と視点", "後期中等教育の改革とこれに関連する高等教育の課題", "生涯学習社会への対応", "改革の実現のために"],
    "1309579": ["今後における教育の在り方", "学校・家庭・地域社会の役割と連携の在り方", "国際化、情報化、科学技術の発展等社会の変化に対応する教育の在り方"],
    "1309655": ["大学・高等学校の入学者選抜の改善", "過度の受験競争の状況", "大学入学者選抜の改善の基本方向"],
    "1309687": ["未来に向けてもう一度我々の足元を見直そう", "もう一度家庭を見直そう"],
    "1309708": ["教育行政における国、都道府県及び市町村の役割分担の在り方について", "教育委員会制度の在り方について"],
    "1309737": ["検討の視点", "初等中等教育の役割", "高等教育の役割", "初等中等教育と高等教育との接続の改善のための連携の在り方", "初等中等教育と高等教育との接続を重視した入学者選抜の改善", "学校教育と職業生活との接続"],
    "1309769": ["少子化の現状と要因", "少子化が教育に及ぼす影響", "少子化に対応するための政策的視点", "教育に伴う経済的負担の軽減"],
    "1309780": ["今なぜ「教養」なのか", "新しい時代に求められる教養とは何か", "高等教育段階における教養教育"],
    # 旧・大学審議会（1996〜2000年の全答申・報告：計13件）
    "1315780": ["なぜ大学院改革が必要か", "これまでの改革の進展状況", "現状の問題点", "問題への対応方策"],
    "1315825": ["大学における教育研究の活性化と教員の流動性", "大学教員の任期制", "関連施策の推進"],
    "1315841": ["今後における高等教育の発展の方向", "高等教育の規模に関する考え方", "大学等の地域配置についての考え方", "臨時的定員の取扱い"],
    "1315873": ["高等教育を取り巻く状況の変化", "現状の問題点", "一層の改善のための方策", "大学設置基準等の改正について"],
    "1315878": ["高等教育におけるマルチメディア活用の展望と課題", "設置基準上の位置付け", "大学設置基準等の改正について"],
    "1315880": ["通信制の大学院の制度創設について", "通信教育を行う大学院の課程", "大学院設置基準の改正について"],
    "1315932": ["21世紀初頭の社会状況と大学像", "大学の個性化を目指す改革方策", "課題探求能力の育成", "大学院の教育研究の高度化・多様化", "自己点検・評価の充実", "第三者評価システムの導入"],
    "1315948": ["単位互換及び大学以外の教育施設等における学修の単位認定に関する事項", "大学院設置基準改正要綱", "短期大学設置基準改正要綱"],
    "1315952": ["大学院入学者選抜改善の基本方向", "大学院入学資格の弾力化", "大学院の入学者選抜実施方法等の在り方", "大学院入学者選抜についての評価の実施"],
    "1315954": ["自己評価等に関する事項", "大学院設置基準改正要綱", "修士課程の標準修業年限に関する事項", "専門大学院の評価"],
    "1315960": ["グローバル化時代において高等教育が目指すべき改革の方向", "情報通信技術の活用", "学生、教員等の国際的流動性の向上"],
    "1315961": ["大学入学者選抜の改善のための基本的な視点", "大学入試センター試験の改善", "各大学における入学者選抜の改善"],
    "1315962": ["教員の資格に関する事項", "授業の方法に関する事項", "卒業の要件に関する事項", "大学通信教育設置基準改正要綱", "高等専門学校設置基準改正要綱"],
    # 旧・教育職員養成審議会（第1〜3次答申）
    "1315369": ["教員に求められる資質能力と教職課程の役割", "教員養成カリキュラムの改善", "カリキュラム以外の免許制度の弾力化"],
    "1315375": ["修士レベルの教員養成の実態", "修士課程を積極的に活用した現職教員の再教育の必要性", "修士課程の修業年限の弾力化"],
    "1315385": ["養成・採用・研修の各段階における教員の資質能力形成に係る役割分担", "採用の改善", "研修の見直し"],
    # 旧・学術審議会（研究評価・学術情報・研究費・人文社会科学など。個別分野の審査・評価は除外）
    "1314927": ["評価の基本的考え方", "研究課題の評価の在り方", "研究面における大学等の評価の在り方"],
    "1314931": ["データベース整備の意義", "データベースの現状と新たな動き", "良質のデータベースを構築するために"],
    "1314934": ["情報に関する学問の範囲・内容及びその推進の意義・必要性", "情報に関する学問の現状と課題", "今後の推進方向"],
    "1314941": ["評価の専門組織の設置", "特別推進研究及び特定領域研究の中間・事後評価の実施と公開", "研究実績・成果の自己申告制度と事後評価"],
    "1314947": ["新プログラム方式による研究をとりまく状況", "新プログラム方式の改善について"],
    "1314950": ["科学研究費補助金をめぐる状況", "科学研究費補助金と他省庁等の研究費", "審査・評価の充実"],
    "1314989": ["学術研究の意義と目指すべき方向", "学術研究の振興に当たっての具体的施策", "優れた研究者の養成・確保"],
    "1315045": ["人文・社会科学の特性と課題", "現代世界を見据えた人文・社会科学の構築を目指して", "人文・社会科学の振興と自然科学との間の協働について"],
}

# 公式本文の確認箇所と編集要約。原文の保存は行わない。
NOTES = {
    "1309426": ("大学入学者選考と高校教育", [
        ("高等学校における累加記録", "大学入学者の選考では、学力検査の成績に加え、高校での学習記録や本人の資質も考慮するよう求めた。"),
        ("全国いっせい", "国が全国一斉に学力検査を行い、合格者が各大学に出願する方式の調査研究を提案した。"),
    ]),
    "1309479": ("大学教育の改善と入学試験", [
        ("その教育目的に応じて", "高等教育機関の種類や教育目的に応じて、各校の特色を生かせる履修基準を設けるよう求めた。"),
        ("学習到達度と進学適性", "入学者選抜では、高校での学習到達度と進学適性を判定し、活用する制度を提案した。"),
    ]),
    "1309491": ("当面する大学教育の課題と大学紛争への対応", [
        ("合議制の審議機関", "評議会や教授会が基本方針を定め、その範囲内で学長や学部長が個別の案件を決める役割分担を示した。"),
        ("学生参加の領域と限界", "学生の意見を取り入れる範囲を、議題に応じて学生に期待できる知識や経験、責任能力から判断するよう提案した。"),
    ]),
    "1309492": ("四六答申｜学校教育の総合的な拡充整備と高等教育改革", [
        ("容易に転学", "入学資格と標準的な履修年数に応じて高等教育機関を分け、学生が異なる種類の学校や課程の間を移りやすくするよう提案した。"),
        ("大学院」および「研究院", "「大学院」と「研究院」では、教育と研究を担う組織を区別し、複数の大学と学生の受け入れや教員の交流で協力する構想を示した。"),
    ]),
    "1315932": ("21世紀の大学像と今後の改革方策", [
        ("課題探求能力の育成", "学生が自ら課題を探求する力を育てるため、学部教育の見直しを求めた。"),
        ("より透明性の高い第三者評価", "各大学の自己点検・評価に第三者評価を加え、結果を教育研究の改善に生かす仕組みを提案した。"),
    ]),
    "1309737": ("接続答申｜初等中等教育と高等教育との接続の改善", [
        ("高校生が大学レベルの教育を履修", "大学が科目等履修生制度を活用し、高校生が大学の授業を受けられる機会を広げるよう求めた。"),
        ("入学者選抜方法もこの受入方針に沿って", "各大学・学部・学科が教育の目的や特色に応じて入学者の受入方針を定め、その方針に沿って選抜方法を設計するよう求めた。"),
    ]),
    "1315960": ("グローバル化答申｜グローバル化時代に求められる高等教育の在り方", [
        ("外国語で討論", "各大学に対し、学生が外国語で討論や発表をできるよう授業の内容や方法を工夫することを求めた。"),
        ("短期留学による日本人学生の海外派遣", "学生が早くから異文化を経験できるよう、短期留学への支援や海外でのインターンシップの拡充を提案した。"),
    ]),
}


def plain(markup: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", markup))).strip()


def extract_links(page: str, inner: str) -> dict[str, str]:
    links = {}
    for href in re.findall(r'<a\b[^>]*href="([^"]+)"', page):
        url = to_canonical_warp_url(urllib.parse.urljoin(inner, href), PID)
        path, _, filename = url.removeprefix(BASE).partition("/toushin/")
        if path in COUNCIL_PATHS and re.fullmatch(r"\d+\.htm", filename):
            links[Path(url).stem] = url
    return links


def normalize_heading(title: str) -> str:
    # 1309579 のように外枠が「文部省 審議会答申等 （...）」になっている表題を正規化。
    wrapped = re.fullmatch(r"文部省\s+審議会答申等\s*（(.+)）", title)
    if wrapped:
        return wrapped.group(1).strip()
    if "中央教育審議会第二次答申" in title:
        base = re.split(r"\s*（中央教育審議会第二次答申", title)[0].strip()
        return f"{base}（第二次答申）"
    heading = re.split(
        r"\s*（(?:第\d+回答申|（?平成\d+年|大学審議会 平成|中央教育審議会(?:\s*答申|（答申）))",
        title,
    )[0].strip()
    return heading


def extract_report_date(title: str, stamp: str) -> str:
    # 1309458/1309459/1309460 のように右上の日付が諮問日になっている旧ページがあるため、
    # 表題に明記された答申日があればそれを優先する。
    title_date = re.search(r"((?:昭和|平成)\d+年\d+月\d+日)", title)
    raw_stamp = title_date.group(1) if title_date else stamp
    raw_stamp = re.sub(r"昭和(\d+)年", lambda m: f"{1925 + int(m[1])}年", raw_stamp)
    return date.fromisoformat(parse_japanese_date(raw_stamp) or "").isoformat()


def parse_record(key: str, url: str, inner: str, page: str) -> dict:
    # タイトルに日付がない答申もある。本文中の諮問日や登録日を拾わないよう表題と直下のみ読む。
    header = re.search(r'<h1>(.*?)</h1>\s*<p class="right">(.*?)</p>', page, re.S)
    if not header:
        raise ValueError(f"{url}: missing title/date")
    title, stamp = map(plain, header.groups())
    cid = COUNCIL_PATHS[url.removeprefix(BASE).split("/toushin/")[0]]
    if key in REPORT_DATES:
        month, confirmed_date = REPORT_DATES[key]
        if stamp.partition(" ")[0] == month:
            stamp = confirmed_date
    iso = extract_report_date(title, stamp)
    document_title = normalize_heading(title)
    # 第2回答申の h1 では「科」が脱落。資料リンクは原表記を保ち、検索用の見出しは本文に合わせる。
    heading = document_title
    if key == "1309416" and document_title == "社会教育の改善に関する答申":
        heading = "社会科教育の改善に関する答申"
    if not "1953-01-01" <= iso <= "2000-12-31" or re.search("要旨|中間|諮問|審議の概要", heading):
        raise ValueError(title)
    number = re.search(r"第(\d+)回答申", title)
    if cid in ("old-shokuin", "old-gakujutsu"):
        # 会議体名と日付を外し、次答申と建議等の区分を残す。次数は会議の回次ではない。
        pattern = r"第[123]次答申" if cid == "old-shokuin" else r"答申|報告|建議|審議のまとめ"
        label = re.search(pattern, title)
        if not label:
            raise ValueError(f"{url}: missing report type in {title}")
        kind = label[0]
        heading = document_title = title.split("（")[0].strip() + f"（{kind}）"
    else:
        kind = "答申" if "答申" in title else "報告" if "報告" in heading else "審議のまとめ"
    body = plain(page[header.end():].split('<h2 class="contact">')[0])
    agenda = SECTIONS[key]
    for section in agenda:
        if section not in body:
            raise ValueError(f"{url}: missing section {section}")
    if key == "1309737":
        # 接続答申は分冊。目次の第4・5章から本文を確認し、公開リンクは目次の永続URLに統一。
        for href, label in re.findall(r'<a href="([^"]+)">(.*?)</a>', page, re.S):
            if plain(label).startswith(("第4章", "第5章")):
                chapter = urllib.parse.urljoin(inner, href)
                if not to_canonical_warp_url(chapter, PID).startswith(BASE + "old_chukyo/old_chukyo_index/toushin/attach/"):
                    raise ValueError(chapter)
                body += plain(fetch_html(chapter))
    headline, notes = NOTES.get(key, (heading, []))
    for fragment, _ in notes:
        if fragment not in body:
            raise ValueError(f"{url}: missing evidence {fragment}")
    return {
        "id": f"{cid}-{key}", "councilId": cid,
        # 無番号の答申に架空の会議回次を割り当てない。表示には termLabel を使う。
        "sessionNumber": int(number[1]) if number else 0,
        "termLabel": number[0] if number else kind,
        "date": iso, "heading": heading, "headline": headline,
        "agenda": agenda, "summary": [note for _, note in notes],
        "sourceArchive": "ndl-warp", "sourceIndexUrl": INDEX, "minutesStatus": "materials_only",
        "materialsUrl": url, "documents": [{"title": document_title, "url": url, "size": "HTML"}],
    }


def fetch_with_retry(url: str, attempts: int = 3) -> tuple[str, str, str]:
    for attempt in range(attempts):
        try:
            return fetch_warp_inner(url)
        except urllib.error.HTTPError as exc:
            if exc.code in (403, 429, 503) and attempt + 1 < attempts:
                wait = 5.0 * (attempt + 1)
                print(f"  [retry] HTTP {exc.code} on {url}, waiting {wait:.0f}s...", file=sys.stderr)
                time.sleep(wait)
                continue
            raise
    raise RuntimeError(f"unreachable retry failure for {url}")


def main() -> None:
    missing_only = "--missing-only" in sys.argv
    existing_by_key: dict[str, dict] = {}
    if missing_only and OUT.exists():
        for rec in json.loads(OUT.read_text(encoding="utf-8")).get("meetings", []):
            key = str(rec.get("id", "")).rsplit("-", 1)[-1]
            if key in SECTIONS:
                existing_by_key[key] = rec

    _, inner, page = fetch_with_retry(INDEX)
    links = extract_links(page, inner)
    meetings = []
    for key in SECTIONS:
        if missing_only and key in existing_by_key:
            meetings.append(existing_by_key[key])
            continue
        time.sleep(0.9)
        url = links[key]
        _, p_inner, p_html = fetch_with_retry(url)
        record = parse_record(key, url, p_inner, p_html)
        meetings.append(record)
        print(record["date"], record["termLabel"], record["heading"])
    meetings.sort(key=lambda m: (m["date"], m["id"]))
    # 全件の照合が済むまで既存ファイルには触れない。
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps({"meetings": meetings}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(OUT)
    print(f"[historical] Saved {len(meetings)} records -> {OUT}")


if __name__ == "__main__":
    main()
