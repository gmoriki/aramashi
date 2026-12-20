# あらましの非公開フィードバック受付

大学職員などが GitHub アカウントなしで誤りや要望を送る窓口です。公開 Worker は `POST /api/feedback` だけを Service Binding でこの Worker に転送します。受付用の公開 URL、閲覧 API、外部 AI への連携はありません。

## ローカル確認

リポジトリ直下で実行します。Node.js 22.13 以降の `node:sqlite`、Python 3、Wrangler 4 を使用します。テストは架空データとメモリ上の SQLite を使い、Siteverify と通知を模擬します。

```sh
npm ci
npm run build
node --test
npm run test:mcp
npm run test:pipeline
python3 pipeline/health_check.py --check-dist
wrangler deploy --dry-run
cd workers/feedback-intake
wrangler d1 execute aramashi-feedback --local --file schema.sql
wrangler deploy --dry-run
```

公開鍵なしでビルドすると、シートを開いても Turnstile は読み込まれず、送信ボタンは無効で代替窓口が表示されます。Astro の開発サーバーだけでは API は動きません。ブラウザ試験ではテスト用ビルドにダミーの `PUBLIC_TURNSTILE_SITE_KEY` を設定し、外部スクリプトと POST をローカルで模擬してください。ローカル用に本番の検証をスキップする分岐はありません。

- ページ表示時は Turnstile を取得しないこと。サイドバー、フッター、スマホのメニューから共通シートを開けること。
- 会議・テーマ末尾から開いて該当する識別子だけが付き、×で外せること。検索結果がないときは検索語も URL も POST に含まれないこと。
- 入力、種別変更、返信先の開閉、再試行、完了表示、Esc で元のシートに戻れることを PC とスマホの幅で確認します。

## 初回の本番設定と出荷判定（運営者が手動で実施）

**受付 Worker を先に用意します。** ルートの `wrangler.jsonc` はサービス名 `aramashi-feedback-intake` を参照するため、サービス未作成のまま公開側をデプロイすると失敗する可能性があります。実行時に binding がない場合の 503 応答はデプロイ時の検査には効きません。

1. 運営者が専用の D1 `aramashi-feedback` を作成し、ここにある `schema.sql` を空の DB に適用します。下記のコマンドはこのディレクトリで、個人の管理環境から実行します。設定のコピーは Git 対象外に置き、コピー内の `database_id` だけを発行された ID に変更します。コピー内の `main` は `../worker.mjs` に変更します。初回の公開前にプラン、復元可能期間と規約を照合します。

   ```sh
   wrangler d1 create aramashi-feedback
   mkdir -p .local
   cp -n wrangler.jsonc .local/wrangler.jsonc
   # 上記の ID と main をコピー側に記入してから実行
   wrangler d1 execute aramashi-feedback --config .local/wrangler.jsonc --remote --file schema.sql
   ```

2. Turnstile の Managed ウィジェットを `aramashi.app` 用に作り、Pre-Clearance は無効にします。公開鍵は後で GitHub Actions のリポジトリ変数 `PUBLIC_TURNSTILE_SITE_KEY` に設定します。秘密鍵 `TURNSTILE_SECRET_KEY` は受付 Worker だけに対話入力します。検証対象は `hostname=aramashi.app` と `action=feedback` です。別のホストで試験する場合は専用のテスト環境・鍵・DB を用意し、公開 Worker の許可リストと受付側のホスト名をそろえます。
3. Cloudflare Email Service で送信専用サブドメイン `notify.aramashi.app` と宛先 `work@gmoriki.com` を検証します。表示された送信認証用 DNS レコードをサブドメインに設定し、親ドメインの SPF・DMARC・受信設定は変更しません。通知先を変更する場合は `NOTIFY_TO_EMAIL` と `send_email.destination_address` を同じ検証済みアドレスにそろえます。通知を止める場合は設定コピーから `send_email` を削除します。
4. 受付 Worker に公開ルート、workers.dev、プレビュー URL、リクエスト本文を扱うログや外部転送がないことを確認します。下記で受付 Worker と秘密鍵を設定します。公開 CI に D1 権限、受付の秘密鍵、受付 Worker のデプロイ手順を追加しません。

   ```sh
   wrangler deploy --config .local/wrangler.jsonc
   wrangler secret put TURNSTILE_SECRET_KEY --config .local/wrangler.jsonc
   ```

5. 公開前に、Cloudflare のプランと WAF（Web アプリケーションファイアウォール）の残り枠を確認します。`http.host eq "aramashi.app" and http.request.method eq "POST" and http.request.uri.path eq "/api/feedback"` に送信元ごとのレート制限を設定し、共有回線での通常利用も確かめます。同一内容の重複防止は大量の異なる投稿を止めません。
6. 公開側のデプロイ用トークンの実効権限を点検し、受付 Worker の変更・D1 の閲覧を許せる主体を運営者に限定します。Service Binding の分離だけでは、同一アカウント全体に対する Workers 編集権限の悪用は防げません。公開側の変更も保護ブランチと人のレビューを経由させます。通知メールは専用ラベルで本業と分け、自動転送・メール要約 AI・外部連携の対象から除外します。
7. 公開前の管理下の試験で送信元 `feedback@notify.aramashi.app` から検証済み宛先に架空の投稿を1通だけ通知します。Gmail で実際の受信、迷惑メール判定、宛先、本文、任意の Reply-To を確認し、「メッセージのソースを表示」で SPF、DKIM、DMARC がすべて PASS であること、From ドメインと認証ドメインの整合を確認します。送信 API の成功だけで到達とは判定しません。失敗時は公開鍵を設定せず、原因を解消してから再検証します。
8. 公開側のビルドに公開鍵を反映し、ブラウザの Network と Cookie で読込時期・送信先・Pre-Clearance 無効を確認します。Content Security Policy の `script-src` と `frame-src` では `https://challenges.cloudflare.com` を許可しています。D1 と通知の試験記録は確認後に消します。

## 受付後の手順

- D1 が原本です。受付日時は UTC、重複判定は種別・本文・添付 ID・任意返信先を合わせた値の SHA-256 で、最初の保存から5分間は再投稿でも成功を返し、二重保存・通知を抑えます。返信先自体は D1 に保存しません。アドレスは本人確認済みではありません。
- `notification_status` は無効時 `disabled`、送信開始前 `pending`、送信 API 成功時 `sent`、例外時 `failed` です。障害時も保存を取り消しません。運営者は D1 管理画面で下記の一覧を定期確認し、失敗・長時間未確定の分は D1 で本文を確認します。自動再送はなく、通知が届かなかった場合は返信先を復元できません。

  ```sql
  SELECT id, created_at, status, notification_status, expires_at
  FROM feedback WHERE notification_status <> 'sent' OR status = 'new'
  ORDER BY created_at;
  ```

- 運営者は受付番号で通知と D1 の行を照合し、確認済みなら `triaged`、採用なら `adopted`、見送りなら `declined`、迷惑投稿なら `spam` に更新します。Gmail のラベルだけでは期限は変わりません。個人・所属を特定できる情報を除いて運営者が書き直した課題だけを `origin:user-form` で手動起票し、対応する行に `public_issue_number` を記録します。原文・通知・要約を公開 CI、外部 LLM、本業の管理ツールへ渡しません。
- 期限は受付日時から通常90日、スパム7日、採否確定30日です。毎日 03:41 JST（18:41 UTC）の Cron で期限以前の行を削除します。運営者は通知メールも期限に合わせて削除し、ゴミ箱も確認します。メールの自動削除はこの Worker の対象外です。
- 削除依頼は `info@gmoriki.com` で受け、日時・会議などを照合して対象を絞り、該当行と通知メールを削除します。復元履歴にも注意し、DB 復旧時は削除対象を再確認します。本文やアドレスを SQL やシェル履歴に直接書かないでください。

Cloudflare 公式資料（2026年12月確認）｜[Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)・[Turnstile の情報利用](https://www.cloudflare.com/turnstile-privacy-policy/)・[メール送信 API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/)・[送信先の制限](https://developers.cloudflare.com/email-service/configuration/send-bindings/)・[D1 の復元期間](https://developers.cloudflare.com/d1/reference/time-travel/)
