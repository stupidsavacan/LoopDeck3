# LoopDeck3

HTMLを中心に動くオフライン学習アプリ。Android版は同じHTMLを表示するWebViewホストです。教材は自分のCloudflare上のAPIで端末間に同期できます。学習記録は端末の中だけに保存します。

## 使う

- Web: https://app.loopdeck3.workers.dev
- [Releases](https://github.com/stupidsavacan/LoopDeck3/releases/latest)（非公開）
  - `LoopDeck3-single-<run>-<attempt>.html`: 保存してブラウザで開く単体HTML
  - `LoopDeck3-signed-release-<run>-<attempt>.apk`: 署名付きAndroidアプリ
  - `SHA256SUMS.txt`: 検証用ハッシュ

HTMLの保存領域はブラウザとファイルの場所ごとに分かれるため、移動する前にバックアップしてください。

## 開発

```sh
npm ci --include=dev
npm run dev:local
npm run verify       # 型検査、単体テスト、ビルド
npm run qa:chrome    # 単体HTMLをChromeで検査
npm run build:single # LoopDeck3.html を生成
```

設計は [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、同期APIの運用は [docs/cloud-sync-cloudflare.md](docs/cloud-sync-cloudflare.md)、Android実機の操作は [docs/android-device-tool.md](docs/android-device-tool.md)、AI向けの要点は [AGENTS.md](AGENTS.md) にあります。

## リリース

mainへのpushで、署名付きAPKと単体HTMLをReleaseのLatestに載せ、WebをCloudflareへデプロイします。タグのpushや `package.json` のバージョン更新は不要です。Releaseの処理は署名とAPK内HTMLの完全一致を確認しますが、単体テストとブラウザQAは別のワークフロー（CI）で動き、失敗してもReleaseは止まりません。PRのCIが通ってからマージしてください。

署名鍵の扱いは [android/README_SIGNING.md](android/README_SIGNING.md) を参照してください。

### アプリ内更新

署名付きリリース版（`com.loopdeck3.app`）は、起動時に1日1回までReleaseのLatestを確認し、新しいビルドがあれば更新を提案します（`AppUpdater.java`）。「更新する」を押したときだけダウンロードし、ハッシュ、パッケージ名、versionCode、署名証明書を確認してからAndroidのインストーラーに渡します。デバッグ版とQA版は更新を確認しません。規則（`UpdateRules.java`）を変えたら `cd android && gradle testDebugUnitTest` を実行してください。
