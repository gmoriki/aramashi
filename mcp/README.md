# あらまし MCP サーバー（読み取り専用・外部依存ゼロ）

文部科学省（中教審・検討会・科技審・国立大学法人評価委員会）・内閣府（CSTI・規制改革・経済財政諮問会議）・内閣官房・デジタル庁・財務省（財政審）の審議会・検討会、国立国会図書館 Web アーカイブ（WARP）、および国会会議録の構造化データ（**6グループ・74会議体。2001年〜現在の会議と、1953年〜2000年の旧審議会の答申・報告**）を、Claude Desktop・Claude Code・Codex・Antigravity・Cursor などの AI から一次資料 URL 付きで直接参照するための軽量 MCP サーバーです。

---

## なぜ MCP 化するのか（公式サイトを普通に RAG するのと何が違うのか）

審議会の配付資料 PDF をそのまま RAG（ベクトル検索）へ投入する場合と、「あらまし」を MCP で引く場合では、**AI が受け取る情報の構造**が根本的に異なります。

| 観点 | 審議会 PDF を自前で RAG する | あらまし MCP をつなぐ |
| :--- | :--- | :--- |
| **時間軸の差分（「前回から何が変わったか」）** | 審議会資料は毎回数割のスライドが使い回されるため、類似チャンク検索だと回次が混ざり、古い検討案を最新決定と取り違えやすい。 | 会議体×回次で整列済み。`compare_sessions` や `diffFromPrevious` で「前回から前進・具体化した点」を直接引ける。 |
| **状態・出典アーカイブの判別** | PDF 本文だけでは「まだ議事録前の資料速報か」「答申段階か」「WARP 過去アーカイブか」の文脈が落ちやすい。 | `minutesStatus`（資料公開／議事録済）・`sourceArchive`（現行公式／`ndl-warp`／`ndl-kokkai`）・`phase`・前後回次 ID が構造化メタデータとして返る。 |
| **部署・テーマ・年範囲の網羅抽出** | 類似上位 k 件しか拾えないため、「IR・評価課が 2028年4月施行に向けて確認すべき事項を全部出す」と取りこぼす。 | `list_action_items` や `search_meetings` の構造フィルタ（部署・テーマ・会議体・年／年範囲・出典アーカイブ）で漏れなく一覧できる。 |
| **自大学の非公開文書との突き合わせ** | 外部 RAG サービスへ自大学の規程・計画書をアップロードすると機密管理上のハードルが高い。 | 手元の AI（ローカル）で自大学規程を開いたまま、外部の政策動向だけを MCP で読み取り専用参照できる。 |
| **維持・更新のコスト** | 各大学・各個人が数千件の資料再取得と再インデクシングを保守する必要がある。 | 「収集・回次整理・差分抽出・公式 URL 紐付け」を 1 箇所で日次更新し、利用者側は読み取り専用でつなぐだけ。 |

### あらまし MCP で「できないこと」（限界の明記）

- **原本 PDF の隅々（例：5MB 参考資料集の 80ページ目の脚注数値）の全文検索はできません。** 原本 PDF は再配布しない設計のため、あらまし MCP は「あたりを付けて変化と構造を掴み、最後に必ず公式 PDF の該当資料へ直行するためのナビゲーター」として使います。
- **収録外の一次ソース（文科省の個別課長通知・文化庁の著作権個別ガイド・個人情報保護委員会・AXIES/NII の個別文書等）は含まれていません。** 収録対象の74会議体には初等中等教育側（小中高の生成 AI ガイドライン改定・次期学習指導要領等）と大学側の関連会議が含まれますが、個別通知や法解釈の最終確認は必ず各機関の一次資料と併用してください。

---

## 実データに即した具体的なユースケース

1. **学内規程と省令改正案のギャップ棚卸し（IR・評価 / 教務）**  
   手元の「自己点検・評価規程」や「DP 運用要領」を AI に読ませた状態で、`get_meeting_detail`（例：`shitsu-hosho-13`、`daigakuin-128`）を引き、2028年4月施行予定の学校教育法施行規則改正案や大学院4段階評価案と現行規程の差分を公式 PDF リンク付きで洗い出す。
2. **学内会議（教授会・企画会議・理事会）向けの前回差分ブリーフ作成**  
   `compare_sessions` で質保証部会や大学分科会・国立大評価委などの直近2回を比較し、「前回から何が前進し、どの公式資料を確認すべきか」を A4 1枚分にまとめる。
3. **部署別の確認実務リストの抽出（法人・経営 / 研究支援 / FD・SD / 教務）**  
   `list_action_items` で担当部署を絞り、2027年・2028年の節目から逆算して今年度中に確認すべき論点と根拠会議の公式 URL を一覧化する。
4. **2001年からの長期政策変遷を WARP・国会答弁と合わせて追う**  
   `search_meetings` の `yearFrom` / `yearTo` と `sourceArchive`（`official` / `ndl-warp` / `ndl-kokkai`）を組み合わせ、2000年代〜2010年代の WARP 過去審議会と現行審議会・国会答弁を公式 URL 付きで突き合わせる。
5. **制度化（法令改正・パブコメ）の節目を確認する**  
   `get_regulatory_updates` で、大学設置基準や学校教育法施行規則の直近改正履歴と e-Gov パブリック・コメントの動きを審議会での議論と接続する。

---

## 技術仕様と接続設定

- **外部 npm パッケージ依存ゼロ**: Node.js 18+ 標準モジュールのみで動くため、`npm install` なしでそのまま起動できます。
- **2つの読み込みモード**:
  - **リモート公開 URL（推奨）**: 環境変数 `ARAMASHI_API_BASE="https://aramashi.app/api/v1"` を渡すと、公開中の最新静的 JSON をキャッシュ付き（既定15分）で取得します。
  - **ローカル**: 環境変数未指定時は、リポジトリ内の `public/api/v1/`（未生成なら `src/data/dataset.json`）を参照します。

### 公開サイトの最新データをリモート参照する場合（Claude Desktop / Antigravity / Cursor 共通）

```bash
git clone https://github.com/gmoriki/aramashi.git
```

```json
{
  "mcpServers": {
    "aramashi": {
      "command": "node",
      "args": ["/path/to/aramashi/mcp/server.mjs"],
      "env": {
        "ARAMASHI_API_BASE": "https://aramashi.app/api/v1"
      }
    }
  }
}
```

### Claude Code CLI から登録する場合

```bash
claude mcp add -e ARAMASHI_API_BASE=https://aramashi.app/api/v1 aramashi -- node /path/to/aramashi/mcp/server.mjs
```

### リポジトリ内のローカルデータを直接参照する場合

```json
{
  "mcpServers": {
    "aramashi": {
      "command": "node",
      "args": ["/path/to/aramashi/mcp/server.mjs"]
    }
  }
}
```

---

## 提供ツール（7本）と階層リソース

| ツール名 | 用途 |
| :--- | :--- |
| `get_overview` | 収録統計・全6政策テーマの現在局面と次回節目・74会議体一覧・直近主要会議を一括取得。`detail: "compact"` で応答量を約半分に抑えられる |
| `search_meetings` | キーワード・テーマ・会議体・部署・開催年（`year` / `yearFrom` / `yearTo`）・出典アーカイブ（`sourceArchive`: `official` / `ndl-warp` / `ndl-kokkai`）・議事録状態で全2,816会議（2026年12月22日時点）を横断検索 |
| `get_meeting_detail` | 個別会議の公式議題・要点・前回からの変化・議事録指摘・PDF 直リンク・前後回次を取得 |
| `get_theme_timeline` | 特定テーマの審議経緯と前回変化の連鎖を時系列で取得 |
| `list_action_items` | 大学部署別の確認実務と対応目安を横断取得 |
| `compare_sessions` | 同一会議体の2回次（既定は最新回と直前回）を並べて比較 |
| `get_regulatory_updates` | 疎結合の制度化データ（e-Gov パブコメ日次蓄積・主要8法令の改正履歴）を取得 |

- **次の手がかり**: 各ツールの応答は `nextSteps` に次に呼ぶとよいツールと引数の例を含みます。ID が見つからない時は、近い候補を `suggestions` で返します。
- **プロトコル**: リモート MCP は `2026-07-28` 版と、`initialize` から始まる従来版の両方に応答します。
- **リソース**: `aramashi://overview.json` / `aramashi://actions.json` / `aramashi://regulatory.json` / `aramashi://regulatory.md` / `aramashi://themes/<slug>.md`
- **Resource Templates（階層 URI）**: `aramashi://themes/{slug}.md` / `aramashi://meetings/{id}.md` / `aramashi://meetings/{id}.json`

## 動作テスト

```bash
npm run test:mcp
# または
node mcp/test.mjs
```
