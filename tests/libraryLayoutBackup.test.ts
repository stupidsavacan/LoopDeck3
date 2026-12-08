// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildHomeFolders } from '../src/core/homeFolders';
import { addUserFolder, emptyLibraryLayout, setModuleTitle, type LibraryLayout } from '../src/core/libraryLayout';
import type { Attempt, InputQuestion, LoopDeckPack } from '../src/core/models';
import { loadBuiltinPacks } from '../src/packs/builtinLoader';
import { resolveActivePacks } from '../src/packs/packResolver';
import { validateBackupPayload } from '../src/storage/backupValidator';
import { readLibraryLayout, writeLibraryLayout } from '../src/storage/libraryLayout';
import type { StudyBackup } from '../src/storage/storageTypes';
import { studyStore as db } from '../src/storage/studyRepository';

const emptyBackup: StudyBackup = {
  format: 'loopdeck3.backup',
  schema: 1,
  exportedAt: '2026-12-01T00:00:00.000Z',
  attempts: [],
  bookmarks: [],
  importedPacks: [],
  importedPackAssets: [],
  reviewCards: [],
  reviewLogs: []
};

const questionA: InputQuestion = { id: 'layout-qa', moduleId: 'layout-ma', type: 'input', prompt: '日本の首都', answer: '東京' };
const questionB: InputQuestion = { id: 'layout-qb', moduleId: 'layout-mb', type: 'input', prompt: '1+1', answer: '2' };
function pack(extra: InputQuestion[] = []): LoopDeckPack {
  return {
    packVersion: 1,
    packId: 'layout-pack',
    title: 'Layout pack',
    folders: [{ id: 'layout-folder', title: 'Pack folder' }],
    modules: [
      { id: 'layout-ma', folderId: 'layout-folder', title: '地理', subject: '社会', questionIds: [questionA.id] },
      { id: 'layout-mb', folderId: 'layout-folder', title: '算数', subject: '数学', questionIds: [questionB.id, ...extra.map((q) => q.id)] }
    ],
    questions: [questionA, questionB, ...extra]
  };
}
const attempt: Attempt = {
  attemptId: 'layout-attempt',
  questionId: questionA.id,
  moduleId: questionA.moduleId,
  answeredAt: '2026-12-01T09:00:00.000Z',
  result: 'correct',
  input: '東京',
  answer: '東京',
  elapsedMs: 1200,
  mode: 'normal'
};

const userLayout = (): LibraryLayout =>
  setModuleTitle(addUserFolder(emptyLibraryLayout(), { id: 'u_mine', title: '期末', moduleIds: ['layout-ma'] }), 'layout-ma', '地理（期末）');

async function shelf(layout = readLibraryLayout()) {
  const view = resolveActivePacks([...loadBuiltinPacks(), ...(await db.getImportedPacks())]);
  return buildHomeFolders(view.packs, view.modules, layout)
    .filter((folder) => folder.id === 'u_mine' || folder.id === 'layout-folder')
    .map((folder) => [folder.id, folder.moduleIds]);
}

beforeEach(async () => {
  await db.restoreSnapshot(emptyBackup, 'replace');
  localStorage.clear();
});
afterEach(async () => {
  await db.restoreSnapshot(emptyBackup, 'replace');
  localStorage.clear();
});

describe('library layout in history backups', () => {
  it('exports the layout and a replace restore brings it back', async () => {
    writeLibraryLayout(userLayout());
    const backup = await db.exportSnapshot();
    expect(backup.libraryLayout).toEqual(userLayout());
    expect(validateBackupPayload(JSON.parse(JSON.stringify(backup))).libraryLayout).toEqual(userLayout());

    writeLibraryLayout(addUserFolder(emptyLibraryLayout(), { id: 'u_other', title: '別', moduleIds: ['x'] }));
    await db.restoreSnapshot(backup, 'replace');
    expect(readLibraryLayout()).toEqual(userLayout());
  });

  it('a merge restore keeps current folders and adds new ones without placing a module twice', async () => {
    const current = addUserFolder(emptyLibraryLayout(), { id: 'u_now', title: '今', moduleIds: ['layout-ma'] });
    writeLibraryLayout(current);
    const incoming: LibraryLayout = {
      version: 1,
      folders: [
        { id: 'u_now', title: '昔の名前', moduleIds: [] },
        { id: 'u_mine', title: '期末', moduleIds: ['layout-ma', 'layout-mb'] }
      ],
      moduleTitles: { 'layout-mb': '算数（期末）' }
    };
    await db.restoreSnapshot({ ...emptyBackup, libraryLayout: incoming }, 'merge');
    expect(readLibraryLayout()).toEqual({
      version: 1,
      folders: [
        { id: 'u_now', title: '今', moduleIds: ['layout-ma'] },
        { id: 'u_mine', title: '期末', moduleIds: ['layout-mb'] }
      ],
      moduleTitles: { 'layout-mb': '算数（期末）' }
    });
  });

  it('imports an old backup without a layout in both modes and leaves the current layout alone', async () => {
    writeLibraryLayout(userLayout());
    const old: Record<string, unknown> = { ...emptyBackup };
    delete old.libraryLayout;
    expect(validateBackupPayload(old)).not.toHaveProperty('libraryLayout');
    await db.restoreSnapshot(old, 'merge');
    expect(readLibraryLayout()).toEqual(userLayout());
    await db.restoreSnapshot(old, 'replace');
    expect(readLibraryLayout()).toEqual(userLayout());
  });

  it('rejects a malformed layout before writing anything', async () => {
    writeLibraryLayout(userLayout());
    for (const libraryLayout of [
      'layout',
      { version: 2, folders: [] },
      { version: 1, folders: 'none' },
      { version: 1, folders: [{ id: 'pack-folder', title: 'x', moduleIds: [] }] },
      { version: 1, folders: [{ id: 'u_a', title: 1, moduleIds: [] }] },
      { version: 1, folders: [{ id: 'u_a', title: 'a', moduleIds: [1] }] },
      { version: 1, folders: [{ id: 'u_a', title: 'a', moduleIds: [] }, { id: 'u_a', title: 'b', moduleIds: [] }] },
      { version: 1, folders: [], moduleTitles: { m: 1 } }
    ]) {
      expect(() => validateBackupPayload({ ...emptyBackup, libraryLayout })).toThrow(/libraryLayout/);
      await expect(db.restoreSnapshot({ ...emptyBackup, attempts: [attempt], libraryLayout }, 'replace')).rejects.toThrow(/libraryLayout/);
    }
    expect(readLibraryLayout()).toEqual(userLayout());
    expect(await db.getAttempts()).toEqual([]);
  });
});

describe('pack re-import and the library layout', () => {
  it('keeps placement, names, answer history and SRS when the same pack is imported again or updated', async () => {
    await db.saveImportedPack(pack());
    await db.recordAnswer(attempt);
    writeLibraryLayout(userLayout());
    const cardsBefore = await db.getReviewCards();
    expect(cardsBefore.map((card) => card.questionId)).toEqual([questionA.id]);
    expect(await shelf()).toEqual([
      ['u_mine', ['layout-ma']],
      ['layout-folder', ['layout-mb']]
    ]);

    // Re-import of identical content, then an update that adds a question elsewhere.
    await db.saveImportedPack(pack());
    await db.saveImportedPack(pack([{ id: 'layout-qc', moduleId: 'layout-mb', type: 'input', prompt: '2+2', answer: '4' }]));

    expect(await shelf()).toEqual([
      ['u_mine', ['layout-ma']],
      ['layout-folder', ['layout-mb']]
    ]);
    expect(readLibraryLayout()).toEqual(userLayout());
    expect((await db.getAttempts()).map((row) => row.attemptId)).toEqual([attempt.attemptId]);
    expect(await db.getReviewCards()).toEqual(cardsBefore);
  });

  it('a removed module is skipped and its pack folder can still come back', async () => {
    writeLibraryLayout(userLayout());
    // The pack is not installed: the user folder is empty and nothing breaks.
    expect(await shelf()).toEqual([['u_mine', []]]);
    await db.saveImportedPack(pack());
    expect(await shelf()).toEqual([
      ['u_mine', ['layout-ma']],
      ['layout-folder', ['layout-mb']]
    ]);
  });
});
