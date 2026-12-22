# 教材同期API

本番は自分のCloudflare（Workers + D1 + R2）で動く https://sync.loopdeck3.workers.dev 。入口は `worker/sync.ts`、処理は `lib/sync-api.ts` と `lib/upload-check.ts`、設定は `wrangler.sync.jsonc`、DBの移行は `drizzle/`。

- API仕様: [cloud-sync-api.md](../docs/cloud-sync-api.md)
- デプロイと初期設定: [cloud-sync-cloudflare.md](../docs/cloud-sync-cloudflare.md)

教材の検証コードは `../src` が正本。`scripts/prepare-protocol.mjs` が `generated/` にまとめるので、`generated/` は直接編集しない。

テストはルートで `npm run test:cloud-server`（ローカルのworkerd・D1・R2を使い、本番には触れない）、型検査はここで `npx tsc --noEmit`。Node 22.13以上が必要。

テーブルを変えるときは `db/schema.ts` を直し、`npm run db:generate` で `drizzle/` に移行を追加する。

## 学習画面で「Failed to fetch」が出るとき

呼び出し元の画面のOriginが `wrangler.sync.jsonc` の `ALLOWED_ORIGINS` に入っているかを先に確認する。未登録だとOPTIONSが403 `origin_not_allowed` になり、ブラウザではこの表示になる。正確なOriginだけを追加して再デプロイする。
