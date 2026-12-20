#!/usr/bin/env python3
"""旧中教審・大学審議会の主要答申等を手動で再取得する。日次収集では実行しない。"""

from __future__ import annotations

import html
import json
import re
import time
import urllib.parse
from datetime import date
from pathlib import Path

from collect_warp import fetch_html, fetch_warp_inner, parse_japanese_date, to_canonical_warp_url

PID = "11293659"
BASE = f"https://warp.ndl.go.jp/info:ndljp/pid/{PID}/www.mext.go.jp/b_menu/shingi/"
INDEX = BASE + "toushin.htm"
OUT = Path(__file__).resolve().parents[1] / "data/raw/historical_archive.json"

# 同名の要旨・中間報告・諮問を混ぜないよう、一覧の文書IDで選定。
# 旧HTMLには見出しタグのない目次や諮問の併載もある。本文中の小見出し・語句を照合して抜粋する。
SECTIONS = {
    "1309426": ["大学入学試験の方法", "大学入学者選抜の基本方針", "短期大学の制度"],
    "1309463": ["趣旨", "目的", "名称", "修業年限", "教育内容", "4年制大学等との関連"],
    "1309468": ["教員養成の基本方針", "教員養成を目的とする大学における養成", "一般の大学における養成", "教員資格の付与", "現職教育"],
    "1309469": ["事業の目標および方法", "事業の内容", "事業の実施体制"],
    "1309479": ["大学の目的・性格について", "大学の設置および組織編成について", "大学の管理運営について", "学生の厚生補導について", "大学の入学試験について", "大学の財政について"],
    "1309491": ["大学紛争の要因とこの答申の課題", "大学問題の解決について関係者に期待するもの", "大学における意思決定とその執行", "大学における学生の地位と役割", "当面する大学紛争の終結に関する大学と政府の責任"],
    "1309492": ["学校教育の改革に関する基本構想", "初等・中等教育の改革に関する基本構想", "高等教育の改革に関する基本構想", "高等教育の多様化", "教育組織と研究組織の機能的な分離", "長期教育計画の策定と推進の必要性"],
    "1309536": ["教員の養成", "教育実習", "教員の採用、研修"],
    "1309737": ["検討の視点", "初等中等教育の役割", "高等教育の役割", "初等中等教育と高等教育との接続の改善のための連携の在り方", "初等中等教育と高等教育との接続を重視した入学者選抜の改善", "学校教育と職業生活との接続"],
    "1309769": ["少子化の現状と要因", "少子化が教育に及ぼす影響", "少子化に対応するための政策的視点", "教育に伴う経済的負担の軽減"],
    "1309780": ["今なぜ「教養」なのか", "新しい時代に求められる教養とは何か", "高等教育段階における教養教育"],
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
        if url.startswith(BASE) and re.fullmatch(r"old_chukyo/old_(?:chukyo|daigaku)_index/toushin/\d+\.htm", url[len(BASE):]):
            links[Path(url).stem] = url
    return links


def parse_record(key: str, url: str, inner: str, page: str) -> dict:
    # タイトルに日付がない答申もある。諮問日や登録日を拾わないよう表題直下のみ読む。
    header = re.search(r'<h1>(.*?)</h1>\s*<p class="right">(.*?)</p>', page, re.S)
    if not header:
        raise ValueError(f"{url}: missing title/date")
    title, stamp = map(plain, header.groups())
    stamp = re.sub(r"昭和(\d+)年", lambda m: f"{1925 + int(m[1])}年", stamp)
    iso = date.fromisoformat(parse_japanese_date(stamp) or "").isoformat()
    heading = re.split(r"\s*（(?:第\d+回答申|（?平成\d+年|大学審議会 平成)", title)[0].strip()
    if not "1954-01-01" <= iso <= "2000-12-31" or re.search("要旨|中間|諮問|審議の概要", heading):
        raise ValueError(title)
    number = re.search(r"第(\d+)回答申", title)
    kind = "答申" if "答申" in heading else "報告" if "報告" in heading else "審議のまとめ"
    cid = "old-daigaku" if "/old_daigaku_index/" in url else "old-chukyo"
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
        "materialsUrl": url, "documents": [{"title": heading, "url": url, "size": "HTML"}],
    }


def main() -> None:
    _, inner, page = fetch_warp_inner(INDEX)
    links = extract_links(page, inner)
    meetings = []
    for key in SECTIONS:
        time.sleep(0.5)
        url = links[key]
        _, inner, page = fetch_warp_inner(url)
        record = parse_record(key, url, inner, page)
        meetings.append(record)
        print(record["date"], record["heading"])
    meetings.sort(key=lambda m: (m["date"], m["id"]))
    # 全件の照合が済むまで既存ファイルには触れない。
    tmp = OUT.with_suffix(".tmp")
    tmp.write_text(json.dumps({"meetings": meetings}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(OUT)


if __name__ == "__main__":
    main()
