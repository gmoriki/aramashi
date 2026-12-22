<div align="center">

<a href="https://aramashi.app/">
  <img src="public/og.png" alt="あらまし — 大学関係者のための高等教育政策ログ" width="760" />
</a>

<br />
<br />

<h1>あらまし</h1>

<p><strong>大学関係者と AI のための、高等教育政策ログ</strong></p>

<p>
  文部科学省・内閣府・デジタル庁・財務省・国会・国立国会図書館 WARP に散在する公開情報を時系列に整理し、<br />
  「前回から何が変わったか」と公式一次資料 URL を、Web と MCP の両方から引けるようにしています。
</p>

<p>
  <a href="https://aramashi.app/"><strong>公開サイト (aramashi.app)</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="#ai--mcp-から使う">AI / MCP 接続</a>
  &nbsp;&middot;&nbsp;
  <a href="#収録データ">収録データ</a>
  &nbsp;&middot;&nbsp;
  <a href="mcp/README.md">MCP 詳細</a>
  &nbsp;&middot;&nbsp;
  <a href="DESIGN_SYSTEM.md">デザイン仕様</a>
</p>

<p>
  <a href="https://github.com/gmoriki/aramashi/actions/workflows/deploy.yml"><img src="https://img.shields.io/github/actions/workflow/status/gmoriki/aramashi/deploy.yml?branch=main&style=flat-square&label=Deploy&color=165940&labelColor=091510" alt="Deploy" /></a>
  <a href="https://github.com/gmoriki/aramashi/actions/workflows/daily-update.yml"><img src="https://img.shields.io/github/actions/workflow/status/gmoriki/aramashi/daily-update.yml?branch=main&style=flat-square&label=Daily%20Update&color=165940&labelColor=091510" alt="Daily Update" /></a>
  <a href="https://aramashi.app/mcp"><img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-165940?style=flat-square&labelColor=091510" alt="Remote MCP" /></a>
  <a href="https://aramashi.app/api/v1/index.json"><img src="https://img.shields.io/badge/Coverage-74%20Councils-165940?style=flat-square&labelColor=091510" alt="Coverage" /></a>
</p>

</div>

> [!NOTE]
> **非公式ツールです** — 制作・運営は森木銀河（[gmoriki.com](https://gmoriki.com/)）。文部科学省・中央教育審議会・国会その他いかなる行政機関とも無関係です。学内判断や引用の際は、必ず同梱の公式 URL で一次資料をご確認ください。

---

## 名前の由来

高等教育政策の専門家ではないものの、その「あらまし」を知りたい人のためにつくりました。議論を厳密に追うことも大切ですが、まずは全体の潮流やおおよその意図をつかむだけでも重要だと考えています。

---

## あらましでできること

| 入口 | 対象 | できること |
| :--- | :--- | :--- |
| **Web アプリ**<br />[aramashi.app](https://aramashi.app/) | 大学職員・教員・研究者 | 74会議体と6つの政策テーマを年表・フィード・一覧で俯瞰し、議事録前の新着資料や前回差分、担当部署ごとの確認実務を一次資料リンク付きで追えます。 |
| **リモート MCP**<br />`https://aramashi.app/mcp` | Claude / ChatGPT / Cursor 等 | 自大学の規程や計画書をあらまし側へアップロードせず、手元の AI から最新の政策動向・回次比較・公式 PDF URL を読み取り専用で直接引けます。 |
| **Agent Skill & 静的 API**<br />`llms.txt` / JSON / Markdown | AI エージェント・自動化 | `npx skills add gmoriki/aramashi` で実務ワークフローを導入できるほか、認証不要の静的 JSON・クリーン Markdown をそのまま取得できます。 |

---

## AI / MCP から使う

### 1. リモート MCP サーバー（おすすめ・インストール不要）

Streamable HTTP 対応の読み取り専用 MCP サーバーを **`https://aramashi.app/mcp`** で公開しています（認証不要・CORS 許可）。Cloudflare 上の静的生成データのみを参照するため、AI が何度検索・比較しても文部科学省等の公式サーバーへ追加負荷はかかりません。

**Claude Code**

```bash
claude mcp add --transport http aramashi https://aramashi.app/mcp
```

**Cursor / MCP 対応クライアント**

```json
{
  "mcpServers": {
    "aramashi": {
      "url": "https://aramashi.app/mcp"
    }
  }
}
```

**Claude.ai / ChatGPT 等**

カスタムコネクタまたは MCP サーバー設定に `https://aramashi.app/mcp` を登録してください。

> [!TIP]
> **Agent Skill を一緒に入れると、調査・差分ブリーフ・規程ギャップ照合がすぐ使えます。**
> ```bash
> npx skills add gmoriki/aramashi
> ```
> MCP サーバーがある環境では MCP を優先し、無い環境では公開エンドポイント（`llms.txt` / JSON / Markdown）へ自動で切り替えます（詳細: [skills/aramashi/SKILL.md](skills/aramashi/SKILL.md)）。手動配置する場合は `skills/aramashi/` を `~/.agents/skills/aramashi/` や `~/.claude/skills/aramashi/` へコピーしてください。

### 接続後に試せるプロンプト例

- 「質向上・質保証システム部会の直近2回を比べて、前回から前進した点と確認すべき公式資料を A4 1枚分にまとめて」
- 「添付した本学の自己点検・評価規程と、2028年4月施行予定の省令改正案のギャップを公式 URL 付きで洗い出して」
- 「教務・IR 担当が今年度中に確認すべき実務と根拠会議を一覧にして」

### 提供ツール（7本）

| ツール | 役割 |
| :--- | :--- |
| `get_overview` | 収録統計・全6テーマの現在局面と次回節目・74会議体一覧を取得 |
| `search_meetings` | キーワード・テーマ・会議体・部署・年範囲・出典アーカイブ・議事録状態で横断検索 |
| `get_meeting_detail` | 個別会議の公式議題・要点・前回からの変化・PDF 直リンク・前後回次を取得 |
| `get_theme_timeline` | 特定テーマの審議経緯と前回変化の連鎖を時系列で取得 |
| `list_action_items` | 大学部署別の確認実務と対応目安を横断取得 |
| `compare_sessions` | 同一会議体の2回次（既定は最新回と直前回）を並べて比較 |
| `get_regulatory_updates` | e-Gov パブコメ日次蓄積・主要8法令の改正履歴を取得 |

RAG との違いや限界、階層リソース URI の仕様は [mcp/README.md](mcp/README.md) または [aramashi.app/about/#ai](https://aramashi.app/about/#ai) を参照してください。なお、接続先 AI における推論時のデータ送信や学習利用の扱いは、利用する AI サービスの契約・学内規程に従ってください（外部送信自体を避けるにはローカル推論環境が必要です）。

<details>
<summary><strong>ローカル stdio MCP サーバーで使う（オフライン環境・外部 npm 依存ゼロ）</strong></summary>

Node.js 18+ 標準モジュールのみで動作します。`git clone` 直後のオフライン環境で Markdown リソースを含め静的配信物を一括生成したい場合は `python3 pipeline/build_ai_exports.py` を実行してください（未生成でも主要リソースは `src/data/dataset.json` からフォールバック生成されます）。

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

</details>

<details>
<summary><strong>静的 AI エンドポイント・Content Negotiation 一覧（認証不要・CORS 許可・UTF-8）</strong></summary>

`Accept: text/markdown` ヘッダ付きで `/`・`/themes/`・`/themes/{slug}/`・`/meetings/{id}/`・`/regulatory/` へアクセスすると対応するクリーン Markdown が返ります。末尾 `.md` のショートカット URL は会議ページ（`/meetings/{id}.md`）とテーマページ（`/themes/{slug}.md`）に対応しています（`/about.md` 等の解説ページは非対応）。

| エンドポイント | 内容 |
| :--- | :--- |
| `https://aramashi.app/llms.txt` | AI 案内インデックス（全エンドポイント・6テーマ・最新会議・74会議体一覧） |
| `https://aramashi.app/llms-full.txt` | 全6テーマと詳細整理付き主要会議を凝縮した単一 Markdown |
| `https://aramashi.app/api/v1/index.json` | API メタデータ・出典条件・エンドポイント一覧 |
| `https://aramashi.app/api/v1/meetings.json` | 全会議の構造化インデックス（`sourceArchive`・公式 URL 含む） |
| `https://aramashi.app/api/v1/meetings/{id}.json` | 個別会議の完全詳細 JSON |
| `https://aramashi.app/api/v1/themes.json` | 全6政策テーマの局面と今後の節目 |
| `https://aramashi.app/api/v1/councils.json` | 6グループ・74会議体と公式一覧 URL |
| `https://aramashi.app/api/v1/actions.json` | 大学部署別の確認実務・対応目安一覧 |
| `https://aramashi.app/api/v1/regulatory.json` | e-Gov パブコメ日次蓄積・主要8法令改正履歴 |
| `https://aramashi.app/md/themes/{slug}.md` | テーマ別クリーン Markdown |
| `https://aramashi.app/md/meetings/{id}.md` | 会議別クリーン Markdown |

</details>

---

## 収録データ

下表の件数は2026年12月22日時点のものです。日々の最新件数は [index.json](https://aramashi.app/api/v1/index.json) で公開しています。

| 軸 | 規模・内容 |
| :--- | :--- |
| **所管グループ・会議体** | **6グループ・74会議体**（中教審／文科省 検討会／科技審・評価委／他府省・内閣／国会／旧審議会〔〜2000〕） |
| **会議・公式資料** | **2,816会議・15,215公式配付資料リンク**（2026年12月22日時点。2001年〜現在の会議に加え、1953年〜2000年の旧審議会の答申・報告60件を含む。国立国会図書館 WARP・国会会議録検索 API も収録元） |
| **横断整理と前回差分** | **6つの政策テーマ × 8つの大学部署**へ横断整理。主要会議（184回）には要点・前回からの変化（`diffFromPrevious`）・確認実務を添付 |
| **制度化トラッカー** | e-Gov パブリック・コメントの日次蓄積と、大学設置基準・学校教育法施行規則・修学支援法施行規則など主要8法令の改正履歴（e-Gov 法令 API v2） |

---

## 仕組み

毎日 02:17 JST に GitHub Actions が各府省・国会・e-Gov の公開情報を収集し、Astro で静的ビルドした成果物を Cloudflare Workers Static Assets へ配信します。

```mermaid
flowchart LR
  subgraph Sources["公開一次ソース"]
    S1["文科省 審議会・検討会"]
    S2["内閣府・内閣官房・デジタル庁・財務省"]
    S3["国会会議録 / NDL WARP / e-Gov"]
  end

  subgraph Pipeline["GitHub Actions (毎日 02:17 JST)"]
    P1["収集・母集団監視"]
    P2["差分要約 (Gemini API)"]
    P3["静的ビルド・MCP/健全性検証"]
    P1 --> P2 --> P3
  end

  subgraph Edge["Cloudflare Workers (aramashi.app)"]
    E1["Web UI (年表・フィード・図解)"]
    E2["リモート MCP (/mcp)"]
    E3["llms.txt / JSON / Markdown"]
  end

  Sources --> Pipeline --> Edge
```

<details>
<summary><strong>ローカルでの開発と検証</strong></summary>

必要環境: Node.js 22+、Python 3.12+（PDF テキスト抽出を行う場合は `poppler` の `pdftotext`）。

```bash
npm install
npm run dev
```

`http://localhost:4321/` で起動します。静的生成・MCP テスト・健全性チェックは次で一括検証できます。

```bash
npm run build
npm run test:mcp
npm run test:feedback
npm run test:workspace
npm run test:pipeline
python3 pipeline/health_check.py --check-dist
```

</details>

<details>
<summary><strong>自動更新・デプロイ構成と GitHub Secrets / Variables</strong></summary>

本番サイトは Astro で静的ビルドし、`wrangler.jsonc` に基づいて **Cloudflare Workers Static Assets**（`aramashi.app`）へ配信します。

1. **デプロイ（`.github/workflows/deploy.yml`）**  
   日次自動更新から呼び出されるほか、急ぎの反映時だけ手動（`workflow_dispatch`）で実行します。`main` へのプッシュだけではデプロイされません。静的ビルド・各種テスト・健全性チェックを通過した場合のみ Cloudflare Workers へ配信します。
2. **毎日 02:17 JST の日次自動更新（`.github/workflows/daily-update.yml`）**  
   文科省・内閣/他府省・国会・e-Gov の収集、親一覧の母集団監視、新規会議の Gemini API 要約（既定 `gemini-4-neon`）、データセット＆AI 配信層の再生成、ビルド・MCP テスト・健全性チェックを実行します。
   - データ更新があれば `main` へ自動コミットしたうえで Cloudflare Workers へデプロイします。
   - 正常時は無音で終了し、エラーまたは健全性警告があった日だけ GitHub Issue（`[あらまし自動保守] 日次パイプライン要確認`）へ自動起票・追記します。警告の内容が前回の投稿と同じ日は追記しません。エラーと処理の失敗は毎回通知します。
   - 抽出済みの PDF 本文は GitHub Actions のキャッシュで翌日へ引き継ぎます。

| 種別 | 名前 | 用途 |
| :--- | :--- | :--- |
| Secret | `CLOUDFLARE_API_TOKEN` | Cloudflare Workers デプロイ用 API トークン |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare アカウント ID |
| Secret | `GEMINI_API_KEY` | 新規会議の差分要約用 Gemini API キー（未設定時は既存要約を保持したまま収集・公開のみ継続） |
| Variable（任意） | `GEMINI_MODEL` | 要約モデル ID（既定: `gemini-4-neon`） |
| Variable（任意） | `SUMMARIZE_MIN_DATE` | 自動要約の対象下限日（既定: `2026-01-01`） |
| Variable（任意） | `SUMMARIZE_MAX_PER_RUN` | 1回あたりの要約件数上限（日次 workflow の既定: `25`） |

</details>

---

## 出典・規約遵守とドキュメント

- **出典**: 各府省ウェブサイト利用規約（公共データ利用規約第1.0版／政府標準利用規約第2.0版・CC BY 4.0 互換）、国立国会図書館 WARP、国会会議録検索システム API、e-Gov 法令 API の公開情報に基づきます。
- **一次資料の扱い**: 原本 PDF は再配布せず、すべて公式 URL へ直リンクします。要約生成のための一時抽出テキストも公開リポジトリには保存しません。
- **取得しないもの**: 文部科学省の RSS 利用規約を遵守し、RSS の取得・再配布および YouTube ライブの録画・文字起こしは行っていません。
- **関連ドキュメント**: [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) / [mcp/README.md](mcp/README.md) / [skills/aramashi/SKILL.md](skills/aramashi/SKILL.md) / [利用規約・プライバシー](https://aramashi.app/terms/)
