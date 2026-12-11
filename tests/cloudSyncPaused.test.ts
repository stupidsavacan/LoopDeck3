// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isCloudSyncEnabled, CLOUD_SYNC_PAUSED_MESSAGE } from '../src/cloud/availability';
import { CloudApi } from '../src/cloud/api';
import { SyncEngine } from '../src/cloud/engine';
import { CloudStore } from '../src/cloud/store';
import { mountCloudSync } from '../src/cloud/ui';
import { nativeCloud, mirrorNative } from '../src/platform/nativeCloud';
import { LocalDatabase, USER_DATA_STORES, CLOUD_STORES } from '../src/storage/indexedDb';
import { StudyRepository } from '../src/storage/studyRepository';

const databases: LocalDatabase[] = [];
let disposeUi: (() => void) | undefined;
beforeEach(() => {
  vi.stubEnv('VITE_CLOUD_SYNC_ENABLED', 'false');
  document.body.innerHTML = '<main id="app"><section class="home-screen"><div class="hero"></div></section></main>';
});
afterEach(() => {
  disposeUi?.();
  disposeUi = undefined;
  for (const db of databases.splice(0)) db.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function context() {
  const db = new LocalDatabase('paused-cloud-' + crypto.randomUUID());
  databases.push(db);
  const store = new CloudStore(db), repo = new StudyRepository(db);
  return { db, store, repo };
}
const snapshot = (db: LocalDatabase) => Promise.all([...USER_DATA_STORES, ...CLOUD_STORES].map(name => db.all(name)));

it('is on by default and only an explicit false build flag pauses it', () => {
  vi.stubEnv('VITE_CLOUD_SYNC_ENABLED', undefined);
  expect(isCloudSyncEnabled()).toBe(true);
  vi.stubEnv('VITE_CLOUD_SYNC_ENABLED', 'false');
  expect(isCloudSyncEnabled()).toBe(false);
});
it('when paused, blocks login and all direct API requests before the transport', async () => {
  expect(isCloudSyncEnabled()).toBe(false);
  const transport = vi.fn();
  const api = new CloudApi('https://sync.test', 'a'.repeat(64), transport);
  await expect(api.login('fixture', 'Paused device')).rejects.toThrow(CLOUD_SYNC_PAUSED_MESSAGE);
  await expect(api.heads()).rejects.toThrow(CLOUD_SYNC_PAUSED_MESSAGE);
  await expect(api.request('/auth/logout-all', {method: 'POST'})).rejects.toThrow(CLOUD_SYNC_PAUSED_MESSAGE);
  expect(transport).not.toHaveBeenCalled();
});

it('keeps saved credentials, pending uploads, downloads and local data intact without scheduling sync', async () => {
  const { db, store, repo } = context();
  await store.configure({key: 'settings', apiUrl: 'https://sync.test', token: 'a'.repeat(64), deviceName: 'Existing device', setupComplete: true});
  await db.request('cloudOutbox', 'readwrite', s => s.put({opId: 'pending-upload', packId: 'local-pack'}));
  await db.request('cloudStaging', 'readwrite', s => s.put({packId: 'pending-download'}));
  await db.request('packs', 'readwrite', s => s.put({packId: 'local-pack', title: 'Keep my material'}));
  await db.request('attempts', 'readwrite', s => s.put({attemptId: 'kept-attempt', questionId: 'q', result: 'correct'}));
  await db.request('bookmarks', 'readwrite', s => s.put({questionId: 'q'}));
  const before = await snapshot(db);
  const apiFactory = vi.fn(), subscribe = vi.spyOn(repo, 'subscribePackChanges');
  const timer = vi.spyOn(globalThis, 'setInterval');
  const bridge = {mirror: vi.fn(), token: vi.fn(), logout: vi.fn()};
  vi.stubGlobal('LoopDeckCloud', bridge);
  const engine = new SyncEngine(store, repo, () => true, apiFactory);
  const stop = engine.start();
  await engine.tick();
  await engine.applyStaged();
  await mirrorNative(db);
  stop();
  expect(engine.status).toBe('disabled');
  expect(apiFactory).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  expect(timer).not.toHaveBeenCalled();
  expect(nativeCloud()).toBeUndefined();
  expect(bridge.mirror).not.toHaveBeenCalled();
  expect(bridge.token).not.toHaveBeenCalled();
  expect(bridge.logout).not.toHaveBeenCalled();
  expect(await snapshot(db)).toEqual(before);
});

it('shows the pause notice even for a logged-in device without offering server actions', async () => {
  const { db, store, repo } = context();
  await store.configure({key: 'settings', apiUrl: 'https://sync.test', token: 'a'.repeat(64), deviceName: 'Existing device', setupComplete: true});
  const before = await snapshot(db), fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  disposeUi = mountCloudSync(store, repo, new SyncEngine(store, repo, () => true));
  const dialog = document.querySelector('dialog')!;
  dialog.showModal = () => { dialog.open = true; };
  (document.querySelector('.cloud-sync-icon') as HTMLButtonElement).click();
  expect(dialog.textContent).toContain(CLOUD_SYNC_PAUSED_MESSAGE);
  expect(dialog.querySelector('input')).toBeNull();
  expect([...dialog.querySelectorAll('button')].map(button => button.textContent)).toEqual(['閉じる']);
  expect(document.querySelector('.cloud-sync-icon')?.getAttribute('aria-label')).toContain('一時停止中');
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(await snapshot(db)).toEqual(before);
});
