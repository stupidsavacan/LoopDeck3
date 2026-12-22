# LoopDeck3

オフライン学習アプリ。TypeScript + Vite、UIフレームワークなし。

## コードから読み取りにくいこと

- **mainへのマージは本番公開。** 署名付きAPKとHTMLのRelease、Cloudflareへのデプロイまで自動で進み、インストール済みのアプリにも更新が案内される。
- 配布物は `LoopDeck3.html` ひとつ。Androidは同じファイルをWebViewで表示するだけなので、学習機能をネイティブ側に作らない。
- 利用者の学習記録は端末のIndexedDBと `localStorage` にしかない（同期は教材だけ）。保存形式を変えるときは、既存データとバックアップが読める移行を付ける。
- クラウド同期はWeb・Android・サーバーのすべてで有効。
- `server/generated/` は `src/` から作る。元ファイル（`protocol.json` の `sources`）を変えたら `npm run test:cloud-server` で再生成し、一緒にコミットする。
- 自動更新はタグ名・APK名・versionCodeの規則に依存する。`UpdateRules.java`、`scripts/android-version.mjs`、`build-android-release.yml` は揃えて変える。

## 確認

- `npm run verify`: 型検査、単体テスト、ビルド
- `npm run qa:chrome`: 単体HTMLを実際のChromeで操作する。画面や操作を変えたとき
- `npm run test:cloud-server`: 同期APIを変えたとき（`server/` でも `npm ci` が必要）
- `npm run device -- <command>`: Android実機のdebug版を操作する（`tools/device/README.md`）

画面はスマホ、iPad横、PCでレイアウトが分かれる。iPadのSafariとAndroidのWebViewの挙動は、PCのChromeでは確かめられない。

## 利用者とのやりとり

利用者は英語を読まない。途中経過、PR、コミットの説明も日本語で書く。
