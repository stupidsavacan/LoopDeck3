import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { Attempt, LoopDeckPack } from '../src/core/models';
import type { ImportedPackAsset } from '../src/packs/packTypes';
import { studyStore } from '../src/storage/studyRepository';

function pack(packId: string): LoopDeckPack {
  return {
    packVersion: 1,
    packId,
    title: 'Image Pack',
    folders: [{ id: 'f', title: 'Folder' }],
    modules: [{ id: 'm', folderId: 'f', title: 'Module', subject: 'demo', questionIds: ['q'] }],
    questions: [{ id: 'q', moduleId: 'm', type: 'input', prompt: 'Question', answer: 'Answer', imageAsset: 'images/map.png' }]
  };
}

function asset(
  packId: string,
  path: string,
  data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
): ImportedPackAsset {
  return { packId, path, mimeType: 'image/png', dataUrl: `data:image/png;base64,${data}` };
}

describe('imported pack asset storage', () => {
  it('saves, reads, merges, overwrites, and deletes assets without deleting learning history', async () => {
    const packId = 'storage-image-pack';
    const savedPack = pack(packId);
    const attempt: Attempt = {
      attemptId: 'asset-storage-attempt',
      questionId: 'q',
      moduleId: 'm',
      answeredAt: '2026-06-10T00:00:00.000Z',
      result: 'wrong',
      input: 'Wrong',
      answer: 'Answer',
      elapsedMs: 1000,
      mode: 'normal'
    };

    await studyStore.addAttempt(attempt);
    await studyStore.saveImportedPackWithAssets(savedPack, [asset(packId, 'images/map.png')], 'replace');
    expect(await studyStore.getPackAsset(packId, 'images/map.png')).toMatchObject({ packId, path: 'images/map.png' });

    await studyStore.saveImportedPackWithAssets(savedPack, [asset(packId, 'images/new.png')], 'upsert');
    expect(await studyStore.getPackAsset(packId, 'images/map.png')).toBeDefined();
    expect(await studyStore.getPackAsset(packId, 'images/new.png')).toBeUndefined();

    const changed = { ...savedPack, questions: savedPack.questions.map((q) => ({ ...q, imageAsset: 'images/new.png' })) };
    await studyStore.saveImportedPackWithAssets(
      changed,
      [asset(packId, 'images/new.png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xn9sAAAAASUVORK5CYII=')],
      'replace'
    );
    expect(await studyStore.getPackAsset(packId, 'images/map.png')).toBeUndefined();
    expect((await studyStore.getPackAsset(packId, 'images/new.png'))?.dataUrl).toBe(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xn9sAAAAASUVORK5CYII='
    );
    expect(await studyStore.getAttempts()).not.toContainEqual(attempt);
    expect((await studyStore.exportSnapshot()).attempts).toContainEqual({ ...attempt, contentRetired: true });

    await studyStore.deleteImportedPack(packId);
    expect(await studyStore.getPackAsset(packId, 'images/new.png')).toBeUndefined();
    expect((await studyStore.getImportedPacks()).some((item) => item.packId === packId)).toBe(false);
    expect(await studyStore.getAttempts()).not.toContainEqual(attempt);
    expect((await studyStore.exportSnapshot()).attempts).toContainEqual({ ...attempt, contentRetired: true });
  });

  it('rejects an existing same-path asset collision atomically during upsert merge', async () => {
    const packId = 'storage-image-path-collision';
    const savedPack = pack(packId);
    await studyStore.deleteImportedPack(packId);
    await studyStore.saveImportedPackWithAssets(savedPack, [asset(packId, 'images/map.png', 'b2xk')], 'replace');

    await expect(
      studyStore.saveImportedPackWithAssets(
        savedPack,
        [asset(packId, 'images/map.png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xn9sAAAAASUVORK5CYII=')],
        'upsert'
      )
    ).rejects.toBeTruthy();

    expect((await studyStore.getPackAsset(packId, 'images/map.png'))?.dataUrl).toBe('data:image/png;base64,b2xk');
    await studyStore.deleteImportedPack(packId);
  });
});

describe('folder deletion', () => {
  it('keeps other modules and their assets, removes empty packs and rejects stale selections', async () => {
    const a = pack('folder-one');
    a.folders.push({ id: 'keep-folder', title: 'Keep' });
    a.modules.push({ ...a.modules[0], id: 'keep', folderId: 'keep-folder', questionIds: ['keep-q'] });
    a.questions.push({ ...a.questions[0], id: 'keep-q', moduleId: 'keep', imageAsset: 'images/keep.png' });
    const b = pack('folder-two');
    b.modules[0].id = 'second';
    b.modules[0].questionIds = ['second-q'];
    b.questions[0].moduleId = 'second';
    b.questions[0].id = 'second-q';
    await studyStore.saveImportedPackWithAssets(a, [asset(a.packId, 'images/map.png'), asset(a.packId, 'images/keep.png')], 'replace');
    const stale = await studyStore.getImportedPacks();
    await studyStore.saveImportedPack(b);
    await expect(studyStore.deleteFolderModules(stale, ['m'])).rejects.toThrow('変更');
    expect(await studyStore.getPackAsset(a.packId, 'images/map.png')).toBeDefined();
    await studyStore.deleteFolderModules(await studyStore.getImportedPacks(), ['m', 'second']);
    const result = await studyStore.getImportedPacks();
    expect(result.some((p) => p.packId === b.packId)).toBe(false);
    expect(result.find((p) => p.packId === a.packId)).toMatchObject({
      modules: [{ id: 'keep' }], questions: [{ id: 'keep-q' }], folders: [{ id: 'keep-folder' }]
    });
    expect(await studyStore.getPackAsset(a.packId, 'images/map.png')).toBeUndefined();
    expect(await studyStore.getPackAsset(a.packId, 'images/keep.png')).toBeDefined();
    await studyStore.deleteImportedPack(a.packId);
  });
});
