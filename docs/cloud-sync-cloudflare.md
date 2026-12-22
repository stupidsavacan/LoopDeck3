# 同期APIを自分のCloudflareで動かす（無料プラン）

ChatGPT Sitesのホスティングが有料化されるため、同じ同期API（Workers＋D1＋R2）を自分のCloudflareアカウントの無料プランへ移す。プロトコルとデータ形式は変えない。

## 無料枠と前提

| 項目 | Workers Free | LoopDeck3の使用量 |
| --- | --- | --- |
| リクエスト | 10万/日 | 数百/日 |
| CPU時間 | **10 ms/リクエスト** | 下記の軽量検証で約5 ms |
| D1 | 5 GB、読み取り500万行/日、書き込み10万行/日 | 小さい |
| R2 | 10 GB-月、Class A 100万/月、Class B 1000万/月 | 教材ZIP×最大10版 |
| リクエスト本文 | 100 MB | 最大32 MiB |

R2を初めて使うときは、ダッシュボードでR2のサブスクリプション手続き（checkout）が必要。無料枠の範囲なら請求は発生しない。

### アップロード検証の軽量化

従来のサーバー側の完全検証（ZIP全体の展開・CRC・意味的Fingerprint）は、1回20〜90 msかかる。そのため、無料枠では1102エラーになる。クライアントが `X-Content-Fingerprint` を送る通常のアップロードでは、[server/lib/upload-check.ts](../server/lib/upload-check.ts) が次だけを行う。

- 中央ディレクトリを既存の上限（件数・展開サイズ・JSON/画像サイズ）で検査する
- `manifest.json` と `questions.json` だけをネイティブの `DecompressionStream` で展開し、CRCを照合する。そこから packId・title・問題数を読む
- Fingerprintはクライアントの値を採用する。`X-Content-SHA256` があれば、R2が保存時にハッシュを照合する（WorkerのCPUを使わない）

ダウンロードした端末は、適用前に必ずSHA-256・ZIP全体・Fingerprintを検証する。そのため、壊れたアップロードが他端末の教材になることはない。完全検証に戻すときは `FULL_UPLOAD_VALIDATION=true` を設定する（Workers Paidが必要）。Fingerprintヘッダーなしの送信は、従来どおり完全検証する。

## デプロイ手順

`server/` で実行する。依存関係は `npm ci` で入れる。

1. Cloudflareアカウントでログインする: `npx wrangler login`
2. D1を作る: `npx wrangler d1 create loopdeck3-sync`。表示された `database_id` を [wrangler.sync.jsonc](../server/wrangler.sync.jsonc) に貼る
3. R2を作る: `npx wrangler r2 bucket create loopdeck3-sync`
4. テーブルを作る: `npx wrangler d1 migrations apply loopdeck3-sync --remote -c wrangler.sync.jsonc`
5. 合言葉を設定する: `npx wrangler secret put SYNC_PASSPHRASE -c wrangler.sync.jsonc`。値はソースやログに残さない
6. 公開する: `npx wrangler deploy -c wrangler.sync.jsonc`（ルートでは `npm run deploy:sync`）。`https://sync.<サブドメイン>.workers.dev` が発行される
7. 確認する: `https://…workers.dev/api/v1/health` が `{"ok":true,…}` を返すこと

ブラウザーで開く学習ページ（Sitesの `loopdeck-study` など）から呼ぶ場合は、そのOriginを `ALLOWED_ORIGINS` に追加して再デプロイする。Androidと単体HTML（`Origin: null`）は設定済み。毎日1回のCronで、不要になったZIPを回収する。

## 現在の公開先

| 用途 | URL | 設定 | 公開コマンド（ルートで実行） |
| --- | --- | --- | --- |
| LoopDeck本体（Web） | https://app.loopdeck3.workers.dev | [wrangler.app.jsonc](../wrangler.app.jsonc) | `npm run deploy:web` |
| 同期API | https://sync.loopdeck3.workers.dev | [server/wrangler.sync.jsonc](../server/wrangler.sync.jsonc) | `npm run deploy:sync` |

アカウントのworkers.devサブドメインは `loopdeck3`、Worker名は `app` と `sync`。Webは `dist/` を静的アセットとして配信する。アプリ・単体HTML・APKには同期APIのURLが最初から入っている。

## mainへのマージで自動デプロイ

[.github/workflows/deploy-cloudflare.yml](../.github/workflows/deploy-cloudflare.yml) が、mainへのpush（PRのマージ）のたびに動く。

- **Web（`app`）**: 毎回デプロイする。`npm test` と `npm run build`（型検査を含む）が通ったときだけ、`dist/` を公開する
- **同期API（`sync`）**: `server/` 以下、または同期APIに同梱するプロトコルの元ファイル（[protocol.json](../server/generated/protocol.json) の `sources`）が変わったときだけデプロイする。デプロイ前にサーバーの型検査と `npm run test:cloud-server` を通す。続けて `d1 migrations apply --remote` を実行する（未適用のマイグレーションがなければ何もしない）。同期APIを先に公開し、成功したらWebを公開する
- デプロイは同時に1つだけ動く。後から来たものは前の完了を待つ
- Actionsタブの「Deploy to Cloudflare」から手動でも実行できる（`deploy_sync` にチェックを入れると同期APIも公開する）
- `VITE_*` の環境変数は不要（同期は既定で有効）。`SYNC_PASSPHRASE` はCloudflare側に保存済みなので、デプロイしても消えない

### 最初に一度だけ行う設定

APIトークンの値はチャットやファイルに貼らず、GitHubのSecretsにだけ保存する。

1. **APIトークンを作る**: Cloudflareダッシュボード → 右上のプロフィール → **API Tokens** → **Create Token** → テンプレート **Edit Cloudflare Workers** の **Use template**
   - 権限に **Account → D1 → Edit** を追加する（マイグレーション用）。テンプレートには Workers Scripts: Edit、Workers R2 Storage: Edit、Account Settings: Read などが入っている。これはそのまま残す
   - **Account Resources** は自分のアカウントだけ、**Zone Resources** は All zones from an account（自分のアカウント）にする
   - **Continue to summary** → **Create Token**。表示された値をコピーする（一度しか表示されない）
2. **Account IDを調べる**: ダッシュボードの **Workers & Pages** を開くと、右側（または **Account details**）に **Account ID** が出る。`npx wrangler whoami` でも分かる
3. **GitHubに2つのSecretを登録する**: リポジトリの **Settings → Secrets and variables → Actions → New repository secret**
   - `CLOUDFLARE_API_TOKEN` … 手順1の値
   - `CLOUDFLARE_ACCOUNT_ID` … 手順2の値

   コマンドなら `gh secret set CLOUDFLARE_API_TOKEN` と `gh secret set CLOUDFLARE_ACCOUNT_ID` を実行し、尋ねられたら値を貼る（コマンド行に値を書かない）
4. **確認する**: Actionsタブで「Deploy to Cloudflare」を **Run workflow** で実行し、緑になればよい。Secretが未設定だと、デプロイのジョブは「Set the CLOUDFLARE_API_TOKEN …」というエラーで止まる

手動の `npm run deploy:web` / `npm run deploy:sync` も今までどおり使える。

## 旧Sitesからの移行

1. 教材と履歴をコピーする（任意）。旧サーバーが応答している間に `server/` で実行する。

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\migrate-sync.ps1
   ```

   旧・新の合言葉を伏せ字の入力欄で尋ねてからコピーする。接続先は [migrate-sync.ps1](../server/scripts/migrate-sync.ps1) に書いてある。2026-12-11に実施済み（12教材、各1版、4.7 MB）

   各教材の保持中の版（最大10版）を古い順に送る。再実行しても版は増えない。アップロードは1ログインにつき60回/時までなので、大量の場合は待ちながら進む。最新版だけでよければ `--latest-only` を付ける。旧サーバーが停止版（`sync_disabled`）でコピーできない場合は、この手順を省略する。各端末の教材はローカルに残っているので、次の手順で送られる。
2. アプリの接続先を変える。
   - Web・単体HTML: [src/cloud/availability.ts](../src/cloud/availability.ts) の `DEFAULT_SYNC_API_ORIGIN`
   - Android: `android/gradle.properties` の `syncApiOrigin`。`*.workers.dev` を許可済み
3. 各端末で新しい接続先にログインする。設定済みの端末は確認ダイアログのあと接続先を切り替える。ローカルの状態は次のように扱う。
   - 共有の選択と未送信の変更は残す。変更は新しい接続先へ送る
   - 新しい接続先に同じ内容がある教材は、ダウンロードせずに同期済みとする
   - 内容が違う教材はクラウド版を受信する
   - 新しい接続先にない共有教材は、初回コピーとして送る
   - Androidは新しいAPKで接続先が変わると、ログイン画面に戻る

## 同期を止めるとき

同期は既定で有効。止めるときは次の3か所を変えて公開し直す。どれも端末の教材・学習記録・未送信データを消さない。

- Web・単体HTML: `VITE_CLOUD_SYNC_ENABLED=false` でビルドする
- Android: `android/gradle.properties` の `cloudSyncEnabled=false`。通信用のブリッジを公開せず、予約済みの通信も始めない
- サーバー: `wrangler.sync.jsonc` の `SYNC_ENABLED` を `true` 以外にする。`/api/v1/*` が503 `sync_disabled` を返す

配布済みのAPKとHTMLは後から変えられないため、すべての通信をすぐ止めるにはサーバー側を止める。
