# あらまし（aramashi.app）

大学関係者と AI のための、高等教育政策ログです。  
文部科学省の審議会・検討会（中央教育審議会・文科省検討会・科学技術・学術審議会・国立大学法人評価委員会）に加え、内閣府（CSTI）・内閣官房・財務省（財政審）・国会（衆参文科／文教委員会）および国立国会図書館 Web アーカイブ（WARP）の公開情報を時系列に整理しています。

- **公開サイト**: https://aramashi.app/
- **制作・運営**: 森木銀河（[gmoriki.com](https://gmoriki.com/)）
- **非公式表示**: 文部科学省・中央教育審議会・国会その他いかなる行政機関とも無関係の非公式ツールです。学内判断や引用の際は必ず同梱の公式 URL で一次資料をご確認ください。

---

## 収録規模と構成

- **5つの所管グループ・49会議体**（中教審／文科省 検討会／科技審・評価委／他府省・内閣／国会）
- **2,376会議・12,836公式配付資料リンク**（2001年〜現在、国立国会図書館 WARP 862件・国会会議録検索 API 925件を含む）
- **6つの政策テーマ × 7つの大学部署**へ横断整理し、直近の主要会議（55回・最新件数は [index.json](https://aramashi.app/api/v1/index.json) 参照）には要点・前回からの変化（`diffFromPrevious`）・確認しておきたい実務を添付
- **疎結合の制度化トラッカー**: e-Gov パブリック・コメントの日次蓄積と、大学設置基準・学校教育法施行規則など主要6法令の改正履歴（e-Gov 法令 API v2）

---

## AI・MCP から直接参照する

手元の AI（Claude Desktop / Claude Code / Antigravity / Cursor 等）へ接続すると、自大学の規程・計画書をあらまし側へアップロードすることなく、最新の高等教育政策動向と公式一次資料 URL を引きながら照合できます。なお、接続先 AI における推論時のデータ送信や学習利用の扱いは、利用する AI サービスの契約・学内規程に従ってください（外部送信自体を避けるにはローカル推論環境が必要です）。

### 1. リモート MCP サーバー（おすすめ・インストール不要）

Streamable HTTP 対応の読み取り専用 MCP サーバーを `https://aramashi.app/mcp` で公開しています（認証不要・CORS許可）。Cloudflare 上の静的生成データのみを参照するため、AI が何度検索・比較しても文部科学省等の公式サーバーへ追加負荷はかかりません。

- **Claude.ai / ChatGPT 等**: カスタムコネクタ / MCP サーバー設定に `https://aramashi.app/mcp` を登録
- **Claude Code**: `claude mcp add --transport http aramashi https://aramashi.app/mcp`
- **Cursor 等**: `{ "mcpServers": { "aramashi": { "url": "https://aramashi.app/mcp" } } }`

オフライン環境やローカルの自前データで使いたい場合は、外部 npm 依存ゼロのローカル stdio MCP サーバー（Node.js 18+）も引き続き利用できます。`git clone` 直後のオフライン環境で Markdown リソースを含め静的配信物を一括生成したい場合は `python3 pipeline/build_ai_exports.py` を実行してください（未生成でも主要リソースは `src/data/dataset.json` からフォールバック生成されます）。詳細なツール一覧（7ツール・階層リソース）は [mcp/README.md](mcp/README.md) または [https://aramashi.app/about/#ai](https://aramashi.app/about/#ai) を参照してください。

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

### 2. 静的 AI エンドポイント・Content Negotiation（認証不要・CORS 許可・UTF-8）

`Accept: text/markdown` ヘッダ付きで `/`・`/themes/`・`/themes/{slug}/`・`/meetings/{id}/`・`/regulatory/` へアクセスすると対応するクリーン Markdown が返ります。また、末尾 `.md` のショートカット URL は会議ページ（`/meetings/{id}.md`）とテーマページ（`/themes/{slug}.md`）に対応しています（`/about.md` 等の解説ページは非対応）。

| パス | 内容 |
| :--- | :--- |
| `https://aramashi.app/llms.txt` | AI 案内インデックス（全エンドポイント・6テーマ・最新会議・49会議体一覧） |
| `https://aramashi.app/llms-full.txt` | 全6テーマと詳細整理付き主要会議を凝縮した単一 Markdown |
| `https://aramashi.app/api/v1/index.json` | API メタデータ・出典条件・エンドポイント一覧 |
| `https://aramashi.app/api/v1/meetings.json` | 全会議の構造化インデックス（`sourceArchive`・公式 URL 含む） |
| `https://aramashi.app/api/v1/meetings/{id}.json` | 個別会議の完全詳細 JSON |
| `https://aramashi.app/api/v1/themes.json` | 全6政策テーマの局面と今後の節目 |
| `https://aramashi.app/api/v1/councils.json` | 5グループ・49会議体と公式一覧 URL |
| `https://aramashi.app/api/v1/actions.json` | 大学部署別の確認実務・対応目安一覧 |
| `https://aramashi.app/api/v1/regulatory.json` | e-Gov パブコメ日次蓄積・主要6法令改正履歴 |
| `https://aramashi.app/md/themes/{slug}.md` | テーマ別クリーン Markdown |
| `https://aramashi.app/md/meetings/{id}.md` | 会議別クリーン Markdown |

### 3. Agent Skill（Claude Code / Codex / Antigravity / Cursor 等）

大学実務の調査・前回差分ブリーフ作成・学内規程とのギャップ照合をすぐ使えるよう、Agent Skill（[skills/aramashi/SKILL.md](skills/aramashi/SKILL.md)）を同梱しています。`aramashi` MCP サーバーがある環境では MCP を優先し、無い環境では公開エンドポイント（`llms.txt` / JSON / Markdown）へ自動で切り替えます。

```bash
npx skills add gmoriki/aramashi
```

手動で配置する場合は、このリポジトリの `skills/aramashi/` を各エージェントのスキルディレクトリ（例: `~/.agents/skills/aramashi/` や `~/.claude/skills/aramashi/`）へコピーしてください。

---

## ローカルでの開発と検証

必要環境: Node.js 22+、Python 3.12+（PDF テキスト抽出を行う場合は `poppler` の `pdftotext`）。

```bash
npm install
npm run dev
```

`http://localhost:4321/` で起動します。静的生成・MCP テスト・健全性チェックは次で一括検証できます。

```bash
npm run build
npm run test:mcp
python3 pipeline/health_check.py --check-dist
```

---

## 自動更新・デプロイ構成（GitHub Actions → Cloudflare Workers）

本番サイトは Astro で静的ビルドし、`wrangler.jsonc` に基づいて **Cloudflare Workers Static Assets**（`aramashi.app`）へ配信します。

1. **プッシュ時デプロイ（`.github/workflows/deploy.yml`）**  
   `main` ブランチへのプッシュ時に静的ビルド・MCP テスト・健全性チェックを実行し、通過した場合のみ Cloudflare Workers へ自動デプロイします。
2. **毎朝 04:00 JST の日次自動更新（`.github/workflows/daily-update.yml`）**  
   文科省・内閣/他府省・国会・e-Gov の収集、親一覧の母集団監視、新規会議の Gemini API 要約（既定 `gemini-4-neon`）、データセット＆AI 配信層の再生成、ビルド・MCP テスト・健全性チェックを実行します。
   - データ更新があれば `main` へ自動コミットしたうえで Cloudflare Workers へデプロイします。
   - 正常時は無音で終了し、エラーまたは健全性警告があった日だけ GitHub Issue（`[あらまし自動保守] 日次パイプライン要確認`）へ自動起票・追記します。

### GitHub リポジトリ設定（Secrets / Variables）

| 種別 | 名前 | 用途 |
| :--- | :--- | :--- |
| Secret | `CLOUDFLARE_API_TOKEN` | Cloudflare Workers デプロイ用 API トークン |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare アカウント ID |
| Secret | `GEMINI_API_KEY` | 新規会議の差分要約用 Gemini API キー（未設定時は既存要約を保持したまま収集・公開のみ継続） |
| Variable（任意） | `GEMINI_MODEL` | 要約モデル ID（既定: `gemini-4-neon`） |
| Variable（任意） | `SUMMARIZE_MIN_DATE` | 自動要約の対象下限日（既定: `2026-01-01`） |
| Variable（任意） | `SUMMARIZE_MAX_PER_RUN` | 1回あたりの要約件数上限（既定: `10`） |

---

## 出典・規約遵守と設計資料

- 公開 HTML・配付資料の参照は、各府省ウェブサイト利用規約（政府標準利用規約第2.0版・CC BY 4.0 互換）、国立国会図書館 WARP、国会会議録検索システム API、e-Gov 法令 API の公開情報に基づきます。
- 原本 PDF は再配布せず、すべて公式 URL へ直リンクします。
- 文部科学省の RSS 利用規約を遵守し、RSS の取得・再配布および YouTube ライブの録画・文字起こしは行っていません。
- デザイン設計の仕様書は [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) にまとめています。
