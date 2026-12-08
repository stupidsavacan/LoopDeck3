import { screenContext } from './support/screenContext';
// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoopDeckPack } from '../src/core/models';
import { resolveActivePacks, withModuleTitles } from '../src/packs/packResolver';
import { renderHomeScreen } from '../src/screens/homeScreen';
import { readExamSetting, writeExamSetting } from '../src/storage/examPlans';
import { readLibraryLayout } from '../src/storage/libraryLayout';

const question = (id: string, moduleId: string) => ({ id, moduleId, type: 'input' as const, prompt: id, answer: id });
const historyPack: LoopDeckPack = {
  packVersion: 1,
  packId: 'history-pack',
  title: '歴史総合',
  folders: [
    { id: 'dec', title: '歴史総合12月' },
    { id: 'extra', title: '歴史総合追加教材' }
  ],
  modules: [
    { id: 'h1', folderId: 'dec', title: '近代化', subject: '社会', questionIds: ['h1-q'] },
    { id: 'h2', folderId: 'extra', title: '資料問題', subject: '社会', questionIds: ['h2-q'] }
  ],
  questions: [question('h1-q', 'h1'), question('h2-q', 'h2')]
};
const chemistryPack: LoopDeckPack = {
  packVersion: 1,
  packId: 'chem-pack',
  title: '化学',
  folders: [{ id: 'chem', title: '化学基礎' }],
  modules: [{ id: 'c1', folderId: 'chem', title: '物質量', subject: '理科', questionIds: ['c1-q'] }],
  questions: [question('c1-q', 'c1')]
};
const setting = { date: '2099-02-20', setAt: '2026-12-01T00:00:00.000Z', restWeekdays: [] };

function mount(navigation: Record<string, () => void> = {}) {
  const root = document.createElement('div');
  root.id = 'app';
  document.body.append(root);
  const catalog = withModuleTitles(resolveActivePacks([historyPack, chemistryPack]), readLibraryLayout().moduleTitles);
  renderHomeScreen(screenContext({ root, catalog, navigation }));
  const nav = document.createElement('nav');
  nav.className = 'bottom-nav';
  root.append(nav);
  return { root, nav };
}

const buttonNamed = (scope: ParentNode, text: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === text)!;
const sheet = () => document.querySelector<HTMLDialogElement>('dialog.bottom-sheet');
const submit = () => sheet()!.querySelector('form')!.requestSubmit();
const folderTitles = (root: HTMLElement) => [...root.querySelectorAll('.organize-head h2')].map((node) => node.textContent);

beforeEach(() => localStorage.clear());
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('home organize mode', () => {
  it('merges folders from two packs, copies the chosen exam date and dissolves back to pack folders', () => {
    writeExamSetting('dec', setting);
    const home = vi.fn();
    const { root, nav } = mount({ home });
    buttonNamed(root, '整理').click();

    expect(root.querySelector('.home-screen')!.classList.contains('is-organizing')).toBe(true);
    expect(nav.hidden).toBe(true);
    expect(root.querySelector('.organize-bar')).not.toBeNull();
    expect(folderTitles(root)).toEqual(['歴史総合12月', '歴史総合追加教材', '化学基礎']);
    const merge = buttonNamed(root, '統合する');
    expect(merge.disabled).toBe(true);

    for (const check of root.querySelectorAll<HTMLInputElement>('.organize-check')) {
      check.checked = true;
      check.dispatchEvent(new Event('change'));
    }
    expect(root.querySelector('.organize-count')!.textContent).toBe('3件選択中');
    expect(merge.disabled).toBe(false);
    merge.click();

    expect(sheet()!.querySelector('h2')!.textContent).toBe('3つのフォルダを統合');
    const radios = [...sheet()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    // Only the source with an exam date is offered, and it is preselected.
    expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([
      ['copy:dec', true],
      ['new', false],
      ['none', false]
    ]);
    const name = sheet()!.querySelector<HTMLInputElement>('input[type="text"]')!;
    name.value = '';
    name.dispatchEvent(new Event('input'));
    expect(sheet()!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    name.value = '2学期期末考査';
    name.dispatchEvent(new Event('input'));
    submit();

    expect(sheet()).toBeNull();
    const [folder] = readLibraryLayout().folders;
    expect(folder).toMatchObject({ title: '2学期期末考査', moduleIds: ['h1', 'h2', 'c1'] });
    expect(readExamSetting(folder.id)).toEqual(setting);
    expect(readExamSetting('dec')).toEqual(setting);
    expect(folderTitles(root)).toEqual(['2学期期末考査']);

    root.querySelector<HTMLButtonElement>('.organize-menu')!.click();
    buttonNamed(sheet()!, 'フォルダを解除').click();
    expect(sheet()!.querySelector('h2')!.textContent).toBe('「2学期期末考査」を解除しますか？');
    submit();
    expect(readLibraryLayout().folders).toEqual([]);
    expect(readExamSetting(folder.id)).toBeUndefined();
    expect(readExamSetting('dec')).toEqual(setting);
    expect(folderTitles(root)).toEqual(['歴史総合12月', '歴史総合追加教材', '化学基礎']);

    buttonNamed(root, '完了').click();
    expect(root.querySelector('.organize-bar')).toBeNull();
    expect(nav.hidden).toBe(false);
    expect(home).toHaveBeenCalled();
  });

  it('opens the new folder exam after merging with 「新しく設定する」', () => {
    const exam = vi.fn();
    const { root } = mount({ exam });
    buttonNamed(root, '整理').click();
    const checks = [...root.querySelectorAll<HTMLInputElement>('.organize-check')];
    for (const check of checks.slice(0, 2)) {
      check.checked = true;
      check.dispatchEvent(new Event('change'));
    }
    buttonNamed(root, '統合する').click();
    const radios = [...sheet()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([
      ['new', false],
      ['none', true]
    ]);
    radios[0].checked = true;
    submit();
    const [folder] = readLibraryLayout().folders;
    expect(exam).toHaveBeenCalledWith(folder.id);
    expect(readExamSetting(folder.id)).toBeUndefined();
  });

  it('renames a module for display, moves it to a new folder and back, and restores the name', () => {
    const { root } = mount();
    buttonNamed(root, '整理').click();
    root.querySelector<HTMLButtonElement>('.organize-row[data-module-id="c1"]')!.click();
    const fields = () => [...sheet()!.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    const radios = () => [...sheet()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios().map((radio) => [radio.value, radio.checked])).toEqual([
      ['pack', true],
      ['new', false]
    ]);
    fields()[0].value = '物質量（期末）';
    const newFolder = radios().find((radio) => radio.value === 'new')!;
    newFolder.checked = true;
    newFolder.dispatchEvent(new Event('change'));
    fields()[1].value = '理科まとめ';
    submit();

    let layout = readLibraryLayout();
    expect(layout.moduleTitles).toEqual({ c1: '物質量（期末）' });
    expect(layout.folders).toMatchObject([{ title: '理科まとめ', moduleIds: ['c1'] }]);
    expect(folderTitles(root)).toEqual(['理科まとめ', '歴史総合12月', '歴史総合追加教材']);
    expect(root.querySelector('.organize-row[data-module-id="c1"] strong')!.textContent).toBe('物質量（期末）');

    // Back to its own pack folder; the emptied user folder stays visible while organizing.
    root.querySelector<HTMLButtonElement>('.organize-row[data-module-id="c1"]')!.click();
    expect(sheet()!.querySelector('h2')!.textContent).toBe('物質量（期末）');
    radios().find((radio) => radio.value === 'pack')!.checked = true;
    submit();
    layout = readLibraryLayout();
    expect(layout.folders).toMatchObject([{ title: '理科まとめ', moduleIds: [] }]);
    expect(folderTitles(root)).toEqual(['理科まとめ', '歴史総合12月', '歴史総合追加教材', '化学基礎']);
    expect(root.querySelector('.organize-empty')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('.organize-row[data-module-id="c1"]')!.click();
    buttonNamed(sheet()!, '名前を戻す').click();
    expect(readLibraryLayout().moduleTitles).toEqual({});
    expect(root.querySelector('.organize-row[data-module-id="c1"] strong')!.textContent).toBe('物質量');
  });

  it('closes a sheet with Escape and shows only filled folders outside organize mode', () => {
    const { root } = mount();
    buttonNamed(root, '整理').click();
    buttonNamed(root, '新規フォルダ').click();
    sheet()!.querySelector<HTMLInputElement>('input[type="text"]')!.value = '空のフォルダ';
    submit();
    expect(folderTitles(root)[0]).toBe('空のフォルダ');
    root.querySelector<HTMLButtonElement>('.organize-row')!.click();
    sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(sheet()).toBeNull();

    document.body.replaceChildren();
    const again = mount();
    expect([...again.root.querySelectorAll('.folder-head h2')].map((node) => node.textContent)).toEqual([
      '歴史総合12月',
      '歴史総合追加教材',
      '化学基礎'
    ]);
  });
});
