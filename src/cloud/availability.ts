// Temporarily paused in shipped builds. Opt in explicitly only for sync QA.
export function isCloudSyncEnabled(): boolean {
  return import.meta.env?.VITE_CLOUD_SYNC_ENABLED === 'true';
}

export const CLOUD_SYNC_PAUSED_MESSAGE = 'クラウド教材同期は一時停止中です。教材・学習記録はこの端末に保存され、教材の読み込み・学習・バックアップは引き続き利用できます。';
