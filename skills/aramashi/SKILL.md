---
name: aramashi
description: 文部科学省（中教審・検討会・科技審・国立大評価委）・内閣府・デジタル庁・財務省・国会および e-Gov 法令・パブコメの高等教育政策ログ「あらまし（aramashi.app）」を使い、大学実務の調査・前回差分ブリーフ作成・自大学規程とのギャップ照合・部署別アクション抽出を行う。文科省審議会、大学設置基準、認証評価、質保証、知の総和、運営費交付金、大学DX・生成AIガイドライン、科研費・大学院改革、FD/SD などの政策動向確認や学内資料作成に使う。
---

# あらまし（aramashi.app）高等教育政策リサーチ・大学実務スキル

大学関係者と AI のための非公式・高等教育政策ログ「あらまし（`https://aramashi.app/`）」を参照し、一次資料 URL 付きで政策動向の調査・前回差分整理・学内規程照合・部署別アクション抽出を行うためのスキルです。

## 必須ルール（品質と出典の境界）

1. **公式一次資料 URL を必ず添え、自動巡回先にはしない**  
   あらましの要約・前回差分（`diffFromPrevious`）・確認実務（`actionItems`）は編集・AI 補助による二次整理です。データの検索・取得は `aramashi` MCP または `aramashi.app` の静的エンドポイント内で完結させ、官公庁・国会等の外部 URL を自動巡回・スクレイピングしないでください。一方で学内判断や引用に使えるよう、回答には必ず同梱の公式 URL（`materialsUrl` / `minutesUrl` / `documents[].url`）を出典確認用として併記する。
2. **公開状態と出典アーカイブを混同しない**  
   - `minutesStatus`：`published`（議事録公開済）／`pending`（資料公開のみ・議事録前）／`materials_only`（資料のみ収録）／`scheduled`（開催案内のみ。開催日が過ぎていれば資料未公開）を区別し、確定事項（答申・省令公布）と検討段階（部会案・資料速報）を書き分ける。
   - `sourceArchive`：`official`（各府省の現行公式ページ）／`ndl-warp`（国立国会図書館 WARP 過去アーカイブ）／`ndl-kokkai`（国会会議録検索 API）を必要に応じて明示する。
3. **未確認の細部を推測で埋めない**  
   原本 PDF は再配布されないため、PDF 本文の細かい数値や脚注、収録外の個別課長通知・文化庁/個人情報保護委員会/AXIES・NII 等の個別文書は取得できない。確認できなかった事項は「原本 PDF / 公式通知で要確認」と明記する。
4. **自大学の非公開文書の取り扱いは利用 AI の規程に従う**  
   あらまし側へ学内文書をアップロードする必要はないが、接続先 AI（クラウド推論を含む）へ非公開規程・中期計画・議事録等を読み込ませる際は、利用する AI サービスの契約・学習オプトアウト設定・学内利用ガイドラインを必ず確認する。外部送信が禁止されている文書は、許可されたローカル推論環境等でのみ扱う。

---

## データ取得経路の選択（優先順）

実行環境に応じて、次の順でデータを取得する。

### 優先 1：MCP サーバー（`aramashi`）が使える場合

`aramashi` MCP ツールが登録されていれば最優先で使う（リモート MCP `https://aramashi.app/mcp` / ローカル stdio のどちらも同一の7ツールを提供）。

| ツール名 | 用途・主な引数 |
| :--- | :--- |
| `get_overview` | 全体統計・全6テーマの現在局面と次回節目・74会議体一覧・直近主要会議を一括取得（`detail: "compact"` で応答を短縮） |
| `search_meetings` | キーワード（`query`）・`theme`・`councilId`・`department`・`year` / `yearFrom` / `yearTo`・`sourceArchive`・`minutesStatus`・`detailedOnly` で全会議を横断検索 |
| `get_meeting_detail` | `meetingId`（例: `shitsu-hosho-13`）の議題・要点・前回変化・議事録指摘・配付資料 PDF 直リンク・前後回次 ID を取得 |
| `get_theme_timeline` | `themeSlug` ごとの審議経緯と前回変化の連鎖を時系列で取得 |
| `list_action_items` | `department` / `theme` / `query` で大学部署別の確認実務と対応目安を横断取得 |
| `compare_sessions` | 同一 `councilId` の2回次（未指定時は最新回と直前回）を並べて比較 |
| `get_regulatory_updates` | `kind`（`all` / `public_comments` / `laws`）・`theme`・`lawId`・`status`（`open` / `result`）・`query` で e-Gov パブコメと主要8法令の改正履歴を取得 |

### 優先 2：MCP が無く、公開サイトへ HTTP アクセスできる場合

`https://aramashi.app` の静的エンドポイント（UTF-8・CORS 許可）を順に読む。

- 入口・全体把握：`https://aramashi.app/llms.txt` または `/api/v1/index.json`
- テーマ一覧・詳細：`/api/v1/themes.json`、`/md/themes/{slug}.md`
- 会議検索・詳細：`/api/v1/meetings.json`、`/api/v1/meetings/{id}.json`、`/md/meetings/{id}.md`
- 会議体一覧・回次：`/api/v1/councils.json`、`/api/v1/councils/{id}/sessions.json`
- 部署別実務：`/api/v1/actions.json`
- 法令改正・パブコメ：`/api/v1/regulatory.json`、`/md/regulatory.md`

> HTTP 401（非公開プレビュー認証）やオフラインで取得できない場合は、認証設定済みの `aramashi` MCP または下記のローカル参照へ切り替える。

### 優先 3：`aramashi` リポジトリを手元で開いている場合

リポジトリ内の `public/api/v1/*.json` および `public/md/**/*.md`（未生成の場合は `src/data/dataset.json`）を直接読み取る。

---

## フィルタ用リファレンス

- **政策テーマ（`themeSlug` / 6種）**
  - `quality-assurance`：認証評価・質保証と新たな評価制度
  - `university-finance`：大学経営・運営費交付金・地域連携
  - `chi-no-sowa`：高等教育の将来像・大学制度改革（知の総和など）
  - `ax-generative-ai`：生成AIガイドラインと教育・大学DX
  - `graduate-kosen`：大学院・高専機能強化・科研費改革
  - `faculty-staff-sd`：教職員集団の形成・教職課程・FD/SD
- **対象部署（`department` / 8種）**  
  `教務` / `学生支援`（2026年12月時点で該当会議なし） / `入試` / `IR・評価` / `FD・SD` / `情報・AI` / `研究支援` / `法人・経営`

---

## 代表的な実務ワークフロー

### 1. 学内会議向けの前回差分ブリーフ（教授会・企画会議・理事会）
1. `get_overview` または `search_meetings` で対象会議体（`councilId`）と最新回次を特定する。
2. `compare_sessions` で直近2回（または指定2回）を比較し、必要に応じて `get_meeting_detail` で主要資料 URL を確認する。
3. **「結論（何が前進したか）→ 前回からの変化 → 自大学で確認すべき点 → 根拠となる公式資料 URL」**の順で簡潔にまとめる。

### 2. 自大学規程・計画書とのギャップ棚卸し
1. ユーザーが手元で指定した学内規程・要領・計画書を読む。
2. 関連する会議（`search_meetings` → `get_meeting_detail`）と制度化動向（`get_regulatory_updates`）を引く。
3. **「現行の学内規定／政策・改正案の動き／ギャップと検討論点／一次資料 URL（確認段階を明記）」**の対応表で返す。

### 3. 部署別の確認実務・スケジュール整理
1. `list_action_items` を `department`（必要に応じて `theme` や `query`）で絞り込む。
2. 重要な項目は `get_meeting_detail` で根拠会議の文脈と公式 URL を補強する。
3. 対応目安時期（2026年度・2027年度・2028年4月施行など）の時系列に並べて提示する。

### 4. 長期政策変遷と制度化（法令・パブコメ）の接続
1. `search_meetings` に `yearFrom` / `yearTo` と `sourceArchive`（`ndl-warp` / `official` / `ndl-kokkai`）を指定し、1953年以降の議論の変遷を追う（2000年以前は旧審議会の答申・報告のみ）。
2. `get_regulatory_updates` で関連法令の改正履歴や募集中のパブコメを接続し、審議会の議論が制度化へどう落ちているかを整理する。

---

## 回答前の最終チェック

- 会議体名・回次・開催日・議事録状態（公開済／資料公開のみ）・公式 URL を明記したか。
- 確定した制度改正と、審議会での検討案・資料速報を区別して書いたか。
- あらまし収録外の細部や原本 PDF 未確認の箇所を、推測で断定していないか。
