// On by default since the API moved to our own Cloudflare (2026-12). Build with
// VITE_CLOUD_SYNC_ENABLED=false to pause all cloud traffic again.
export function isCloudSyncEnabled(): boolean {
  return import.meta.env?.VITE_CLOUD_SYNC_ENABLED !== 'false';
}

export const CLOUD_SYNC_PAUSED_MESSAGE = 'クラウド教材同期は一時停止中です。教材・学習記録はこの端末に保存され、教材の読み込み・学習・バックアップは引き続き利用できます。';

/**
 * The old ChatGPT Sites API. A device still configured for it is treated as logged out, so
 * the login form (pre-filled with DEFAULT_SYNC_API_ORIGIN) moves its library to the new server.
 */
export function isRetiredSyncOrigin(url: string | undefined): boolean {
  try {
    return !!url && new URL(url).hostname.endsWith('.chatgpt.site');
  } catch {
    return false;
  }
}

/** Sync API origin pre-filled on the login form (own Cloudflare Worker). */
export const DEFAULT_SYNC_API_ORIGIN = 'https://sync.loopdeck3.workers.dev';
