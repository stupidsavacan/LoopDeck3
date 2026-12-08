// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { examFolders } from '../src/core/examPlan';
import { buildHomeFolders, homeModuleMatches } from '../src/core/homeFolders';
import {
  addUserFolder,
  dissolveUserFolder,
  emptyLibraryLayout,
  mergeLibraryLayouts,
  moveModule,
  newUserFolderId,
  parseLibraryLayout,
  renameUserFolder,
  setModuleTitle,
  type LibraryLayout
} from '../src/core/libraryLayout';
import type { LoopDeckPack, ModuleInfo } from '../src/core/models';
import { resolveActivePacks, withModuleTitles } from '../src/packs/packResolver';
import { copyExamSetting, readExamSetting, writeExamSetting } from '../src/storage/examPlans';
import { LIBRARY_LAYOUT_KEY, readLibraryLayout, writeLibraryLayout } from '../src/storage/libraryLayout';

function moduleOf(id: string, folderId: string, title = id): ModuleInfo {
  return { id, folderId, title, subject: '社会', questionIds: [`${id}-q1`] };
}

// Two packs: history (pack A, folders 12月 and 追加) and chemistry (pack B, folder 化学基礎).
const history = moduleOf('history-dec', 'dec', '歴史総合12月');
const historyExtra = moduleOf('history-extra', 'extra', '歴史総合追加教材');
const historyMore = moduleOf('history-more', 'dec', '歴史総合12月その2');
const chemistry = { ...moduleOf('chem', 'chem-basic', '化学基礎'), subject: '理科' };
const packA: LoopDeckPack = {
  packVersion: 1,
  packId: 'pack-a',
  title: '歴史総合',
  folders: [
    { id: 'dec', title: '歴史総合12月' },
    { id: 'extra', title: '歴史総合追加教材' }
  ],
  modules: [history, historyExtra, historyMore],
  questions: []
};
const packB: LoopDeckPack = {
  packVersion: 1,
  packId: 'pack-b',
  title: '化学',
  folders: [{ id: 'chem-basic', title: '化学基礎' }],
  modules: [chemistry],
  questions: []
};
const packs = [packA, packB];
const modules = [history, historyExtra, historyMore, chemistry];

const summary = (layout: LibraryLayout, visible = modules) =>
  buildHomeFolders(packs, visible, layout).map((folder) => [folder.kind, folder.title, folder.moduleIds]);

function merged(): LibraryLayout {
  return addUserFolder(emptyLibraryLayout(), {
    id: 'u_term2',
    title: '2学期期末考査',
    moduleIds: ['history-dec', 'history-more', 'history-extra', 'chem']
  });
}

describe('buildHomeFolders with a library layout', () => {
  it('keeps the pack arrangement without a layout', () => {
    expect(summary(emptyLibraryLayout())).toEqual([
      ['authored', '歴史総合12月', ['history-dec', 'history-more']],
      ['authored', '歴史総合追加教材', ['history-extra']],
      ['authored', '化学基礎', ['chem']]
    ]);
  });

  it('merges folders from different packs into one user folder; the emptied pack folders disappear', () => {
    const folders = summary(merged());
    expect(folders).toEqual([['user', '2学期期末考査', ['history-dec', 'history-more', 'history-extra', 'chem']]]);
    // Nothing lost, nothing shown twice.
    expect(folders.flatMap(([, , ids]) => ids).sort()).toEqual(modules.map((module) => module.id).sort());
  });

  it('puts user folders first and only takes the modules they claim', () => {
    const layout = addUserFolder(emptyLibraryLayout(), { id: 'u_mix', title: 'まとめ', moduleIds: ['history-more', 'chem'] });
    expect(summary(layout)).toEqual([
      ['user', 'まとめ', ['history-more', 'chem']],
      ['authored', '歴史総合12月', ['history-dec']],
      ['authored', '歴史総合追加教材', ['history-extra']]
    ]);
  });

  it('moves a module into a user folder, a new folder, and back to its pack folder', () => {
    let layout = merged();
    layout = moveModule(layout, 'chem', undefined);
    expect(summary(layout)).toEqual([
      ['user', '2学期期末考査', ['history-dec', 'history-more', 'history-extra']],
      ['authored', '化学基礎', ['chem']]
    ]);
    layout = addUserFolder(layout, { id: 'u_new', title: '理科', moduleIds: ['chem'] });
    layout = moveModule(layout, 'history-extra', 'u_new');
    expect(summary(layout)).toEqual([
      ['user', '2学期期末考査', ['history-dec', 'history-more']],
      ['user', '理科', ['chem', 'history-extra']]
    ]);
  });

  it('dissolving a user folder returns its modules to their pack folders', () => {
    const layout = dissolveUserFolder(merged(), 'u_term2');
    expect(summary(layout)).toEqual(summary(emptyLibraryLayout()));
    expect(layout.folders).toEqual([]);
  });

  it('merging a user folder with a pack folder replaces the user folder in place', () => {
    let layout = addUserFolder(emptyLibraryLayout(), { id: 'u_a', title: 'A', moduleIds: ['history-dec'] });
    layout = addUserFolder(layout, { id: 'u_b', title: 'B', moduleIds: ['history-more'] });
    layout = addUserFolder(layout, { id: 'u_ab', title: 'AB', moduleIds: ['history-dec', 'chem'] }, ['u_a']);
    expect(layout.folders.map((folder) => [folder.id, folder.moduleIds])).toEqual([
      ['u_ab', ['history-dec', 'chem']],
      ['u_b', ['history-more']]
    ]);
  });

  it('skips module ids that no longer exist and keeps empty user folders for the organizer', () => {
    const layout = parseLibraryLayout({
      version: 1,
      folders: [
        { id: 'u_gone', title: '消えた教材', moduleIds: ['deleted-module'] },
        { id: 'u_keep', title: '残る', moduleIds: ['deleted-module-2', 'chem'] }
      ],
      moduleTitles: {}
    });
    const folders = buildHomeFolders(packs, modules, layout);
    expect(folders.map((folder) => [folder.kind, folder.id, folder.moduleIds])).toEqual([
      ['user', 'u_gone', []],
      ['user', 'u_keep', ['chem']],
      ['authored', 'dec', ['history-dec', 'history-more']],
      ['authored', 'extra', ['history-extra']]
    ]);
    // Exam targets only include folders that hold something.
    expect(examFolders(packs, modules, layout).map((folder) => folder.id)).toEqual(['u_keep', 'dec', 'extra']);
  });

  it('never shows one module in two user folders', () => {
    const raw = {
      version: 1,
      folders: [
        { id: 'u_one', title: '1', moduleIds: ['chem', 'chem', 'history-dec'] },
        { id: 'u_two', title: '2', moduleIds: ['chem', 'history-extra'] },
        { id: 'u_one', title: 'duplicate id', moduleIds: ['history-more'] }
      ],
      moduleTitles: {}
    };
    const layout = parseLibraryLayout(raw);
    expect(layout.folders.map((folder) => [folder.id, folder.moduleIds])).toEqual([
      ['u_one', ['chem', 'history-dec']],
      ['u_two', ['history-extra']]
    ]);
    // Even an unnormalized layout cannot place a module twice.
    const folders = buildHomeFolders(packs, modules, raw as LibraryLayout);
    const shown = folders.flatMap((folder) => folder.moduleIds);
    expect(shown.length).toBe(new Set(shown).size);
    // Adding a folder takes its modules away from the others.
    const next = addUserFolder(layout, { id: 'u_three', title: '3', moduleIds: ['chem'] });
    expect(next.folders.map((folder) => folder.moduleIds)).toEqual([['history-dec'], ['history-extra'], ['chem']]);
  });

  it('ignores a user folder whose id collides with a pack folder', () => {
    const layout = { version: 1 as const, folders: [{ id: 'dec', title: 'bad', moduleIds: ['chem'] }], moduleTitles: {} };
    expect(summary(layout)).toEqual(summary(emptyLibraryLayout()));
  });

  it('follows an explicit order and keeps unlisted folders after it', () => {
    const layout = { ...merged(), order: ['chem-basic', 'u_term2'] };
    const moved = moveModule(layout, 'chem', undefined);
    expect(summary(moved).map(([, title]) => title)).toEqual(['化学基礎', '2学期期末考査']);
  });

  it('renames user folders and keeps a name when the new one is blank', () => {
    const layout = renameUserFolder(merged(), 'u_term2', '  期末  まとめ ');
    expect(layout.folders[0].title).toBe('期末 まとめ');
    expect(renameUserFolder(layout, 'u_term2', '   ').folders[0].title).toBe('期末 まとめ');
  });

  it('creates unique user folder ids', () => {
    const first = newUserFolderId([], () => 0.5);
    expect(first).toMatch(/^u_[a-z0-9]+$/);
    let calls = 0;
    const second = newUserFolderId([first], () => (calls++ === 0 ? 0.5 : 0.25));
    expect(second).not.toBe(first);
  });
});

describe('module display names', () => {
  it('overrides titles in the display view only and keeps the original for search, icons and packs', () => {
    const view = resolveActivePacks(packs);
    const layout = setModuleTitle(emptyLibraryLayout(), 'chem', '化学（期末）', '化学基礎');
    const display = withModuleTitles(view, layout.moduleTitles);
    const shown = display.moduleById.get('chem')!;
    expect(shown.title).toBe('化学（期末）');
    expect(shown.originalTitle).toBe('化学基礎');
    expect(display.modules.find((module) => module.id === 'chem')).toBe(shown);
    // Packs and the raw view are untouched.
    expect(view.moduleById.get('chem')!.title).toBe('化学基礎');
    expect(display.packs[1].modules[0].title).toBe('化学基礎');
    expect(display.packs[1].modules[0]).not.toHaveProperty('originalTitle');
    // Search matches both names.
    expect(homeModuleMatches(shown, '期末')).toBe(true);
    expect(homeModuleMatches(shown, '化学基礎')).toBe(true);
    // Reapplying to a display view (e.g. after 名前を戻す) restores the pack title.
    const restored = withModuleTitles(display, setModuleTitle(layout, 'chem', undefined).moduleTitles).moduleById.get('chem')!;
    expect(restored).toEqual(chemistry);
    expect(withModuleTitles(view, {})).toBe(view);
  });

  it('drops an override equal to the original title', () => {
    const layout = setModuleTitle(emptyLibraryLayout(), 'chem', '化学基礎', '化学基礎');
    expect(layout.moduleTitles).toEqual({});
  });
});

describe('library layout storage', () => {
  beforeEach(() => localStorage.clear());

  it('saves and reads the layout', () => {
    const layout = setModuleTitle(merged(), 'chem', '化学（期末）');
    expect(writeLibraryLayout(layout)).toBe(true);
    expect(readLibraryLayout()).toEqual(layout);
    expect(JSON.parse(localStorage.getItem(LIBRARY_LAYOUT_KEY)!).version).toBe(1);
  });

  it('falls back to an empty layout for missing or broken data and drops garbage entries', () => {
    expect(readLibraryLayout()).toEqual(emptyLibraryLayout());
    localStorage.setItem(LIBRARY_LAYOUT_KEY, '{broken');
    expect(readLibraryLayout()).toEqual(emptyLibraryLayout());
    localStorage.setItem(LIBRARY_LAYOUT_KEY, JSON.stringify({ version: 2, folders: [{ id: 'u_x', title: 'x', moduleIds: [] }] }));
    expect(readLibraryLayout()).toEqual(emptyLibraryLayout());
    localStorage.setItem(
      LIBRARY_LAYOUT_KEY,
      JSON.stringify({
        version: 1,
        folders: [null, 'x', { id: 'not-user', title: 'a', moduleIds: [] }, { id: 'u_ok', title: '', moduleIds: ['m', 3, '', 'm2'] }],
        order: 'nope',
        moduleTitles: { m: '名前', m2: 42, m3: '   ' }
      })
    );
    expect(readLibraryLayout()).toEqual({
      version: 1,
      folders: [{ id: 'u_ok', title: '新しいフォルダ', moduleIds: ['m', 'm2'] }],
      moduleTitles: { m: '名前' }
    });
  });

  it('reports a refused write', () => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error('quota');
    };
    try {
      expect(writeLibraryLayout(merged())).toBe(false);
    } finally {
      Storage.prototype.setItem = setItem;
    }
  });
});

describe('backup layout merge', () => {
  it('keeps current folders and names, adds new incoming folders without stealing modules', () => {
    const current = setModuleTitle(addUserFolder(emptyLibraryLayout(), { id: 'u_cur', title: '今', moduleIds: ['chem'] }), 'chem', '今の名前');
    const incoming: LibraryLayout = {
      version: 1,
      folders: [
        { id: 'u_cur', title: '古い', moduleIds: ['history-dec'] },
        { id: 'u_new', title: '新しい', moduleIds: ['chem', 'history-extra'] }
      ],
      moduleTitles: { chem: '古い名前', 'history-dec': '歴史' }
    };
    expect(mergeLibraryLayouts(current, incoming)).toEqual({
      version: 1,
      folders: [
        { id: 'u_cur', title: '今', moduleIds: ['chem'] },
        { id: 'u_new', title: '新しい', moduleIds: ['history-extra'] }
      ],
      moduleTitles: { chem: '今の名前', 'history-dec': '歴史' }
    });
  });
});

describe('exam plans of user folders', () => {
  beforeEach(() => localStorage.clear());
  const setting = { date: '2027-02-20', setAt: '2027-01-01T00:00:00.000Z', restWeekdays: [0] };

  it('copies a source plan to the merged folder and keeps the source plan for when it comes back', () => {
    writeExamSetting('dec', setting);
    expect(copyExamSetting('dec', 'u_term2')).toBe(true);
    expect(readExamSetting('u_term2')).toEqual(setting);
    expect(readExamSetting('dec')).toEqual(setting);
    expect(copyExamSetting('extra', 'u_other')).toBe(false);
    expect(readExamSetting('u_other')).toBeUndefined();

    // The merged folder is the exam target now; the emptied pack folder is not, until it is dissolved.
    const layout = merged();
    expect(examFolders(packs, modules, layout).map((folder) => [folder.id, folder.modules.length])).toEqual([['u_term2', 4]]);
    expect(examFolders(packs, modules, dissolveUserFolder(layout, 'u_term2')).map((folder) => folder.id)).toEqual([
      'dec',
      'extra',
      'chem-basic'
    ]);
  });
});
