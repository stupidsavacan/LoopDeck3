import 'fake-indexeddb/auto';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { LocalDatabase } from '../src/storage/indexedDb';
import { StudyRepository } from '../src/storage/studyRepository';
import { CloudStore } from '../src/cloud/store';
import type { LoopDeckPack } from '../src/core/models';
import type { CloudRevision } from '../src/cloud/api';
import type { PackSyncState, SyncJob } from '../src/storage/cloudRecords';
import { isRetiredSyncOrigin } from '../src/cloud/availability';
const databases: LocalDatabase[] = [];
vi.stubEnv('VITE_CLOUD_SYNC_ENABLED', 'true');
function pack(id: string, answer = 'A'): LoopDeckPack {
  return {
    packVersion: 1,
    packId: id,
    title: 'Pack',
    folders: [{ id: id + '-f', title: 'Folder' }],
    modules: [{ id: id + '-m', folderId: id + '-f', title: 'Module', subject: 'demo', questionIds: [id + '-q'] }],
    questions: [{ id: id + '-q', moduleId: id + '-m', type: 'input', prompt: 'A?', answer }]
  };
}
const head = (packId: string, contentFingerprint = 'f'.repeat(64)): CloudRevision => ({
  packId,
  revision: 1,
  contentFingerprint,
  sha256: '1'.repeat(64),
  size: 12,
  title: 'Cloud',
  questions: 1,
  committedAt: '2026-12-11T00:00:00Z'
});
afterEach(() => {
  for (const db of databases) db.close();
  databases.length = 0;
});

describe('moving a set-up library to another sync server', () => {
  it('keeps choices and unsent edits, drops old revisions and uploads packs the new server lacks', async () => {
    const db = new LocalDatabase('cloud-switch-' + crypto.randomUUID());
    databases.push(db);
    const repo = new StudyRepository(db),
      cloud = new CloudStore(db);
    for (const id of ['same', 'missing', 'edited', 'local']) await repo.saveImportedPack(pack(id));
    await cloud.configure({ key: 'settings', apiUrl: 'https://old.test', token: 'old', deviceName: 'pc', setupComplete: false });
    await cloud.setup(['same', 'missing', 'edited'], [], [head('same'), head('missing'), head('edited')]);
    // As after many syncs with the old server.
    await db.transact('packSync', 'readwrite', (tx) => {
      for (const packId of ['same', 'missing', 'edited'])
        tx.objectStore('packSync').put({ packId, mode: 'enabled', generation: 1, dirty: false, remoteRevision: 57, syncedFingerprint: 'f'.repeat(64) });
    });
    await repo.saveImportedPack(pack('edited', 'Changed'));
    const [edit] = await db.all<SyncJob>('cloudOutbox');
    expect(edit.packId).toBe('edited');
    await expect(
      cloud.configure({ key: 'settings', apiUrl: 'https://new.test', token: 'x', deviceName: 'pc', setupComplete: true })
    ).rejects.toThrow(/変更できません/);

    await cloud.switchServer('https://new.test', 'new', 'pc', [head('same')]);

    const settings = await cloud.settings();
    expect(settings).toMatchObject({ apiUrl: 'https://new.test', token: 'new', setupComplete: true });
    const states = new Map((await db.all<PackSyncState>('packSync')).map((s) => [s.packId, s]));
    for (const s of states.values()) expect(s.remoteRevision).toBeUndefined();
    expect(states.get('same')).toMatchObject({ mode: 'enabled', dirty: false, syncedFingerprint: 'f'.repeat(64) });
    expect(states.get('missing')).toMatchObject({ mode: 'enabled', dirty: true, generation: 2 });
    expect(states.get('edited')).toMatchObject({ mode: 'enabled', dirty: true });
    expect(states.get('local')?.mode).toBe('localOnly');
    const jobs = new Map((await db.all<SyncJob>('cloudOutbox')).map((j) => [j.packId, j]));
    expect([...jobs.keys()].sort()).toEqual(['edited', 'missing']);
    expect(jobs.get('missing')).toMatchObject({ onlyIfAbsent: true, generation: 2 });
    // The unsent edit survives with a new operation ID and is not an initial-only upload.
    expect(jobs.get('edited')!.opId).not.toBe(edit.opId);
    expect(jobs.get('edited')!.pack.questions[0]).toMatchObject({ answer: 'Changed' });
    expect(jobs.get('edited')!.onlyIfAbsent).toBeFalsy();
    expect(await db.all('cloudStaging')).toHaveLength(0);
  });
  it('treats a device still set to the retired Sites API as logged out so it can move', async () => {
    const db = new LocalDatabase('cloud-switch-' + crypto.randomUUID());
    databases.push(db);
    const cloud = new CloudStore(db);
    await cloud.configure({ key: 'settings', apiUrl: 'https://loopdeck3-sync-20261022.salmon1124.chatgpt.site', token: 'old', deviceName: 'pc', setupComplete: true });
    expect(await cloud.settings()).toMatchObject({ setupComplete: true, token: undefined });
    await cloud.switchServer('https://loopdeck3-sync.example.workers.dev', 'new', 'pc', []);
    expect(await cloud.settings()).toMatchObject({ apiUrl: 'https://loopdeck3-sync.example.workers.dev', token: 'new' });
    expect(isRetiredSyncOrigin('https://x.workers.dev')).toBe(false);
    expect(isRetiredSyncOrigin('not a url')).toBe(false);
  });
  it('refuses to switch a library that never finished setup', async () => {
    const db = new LocalDatabase('cloud-switch-' + crypto.randomUUID());
    databases.push(db);
    const cloud = new CloudStore(db);
    await cloud.configure({ key: 'settings', apiUrl: 'https://old.test', token: 'old', deviceName: 'pc', setupComplete: false });
    await expect(cloud.switchServer('https://new.test', 'new', 'pc', [])).rejects.toThrow();
    expect((await cloud.settings())?.apiUrl).toBe('https://old.test');
  });
});
