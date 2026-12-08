import type { ScreenContext } from '../app/context';
import { buildHomeFolders, type HomeFolder } from '../core/homeFolders';
import {
  addUserFolder,
  cleanLibraryTitle,
  dissolveUserFolder,
  MAX_LIBRARY_TITLE_LENGTH,
  moveModule,
  newUserFolderId,
  renameUserFolder,
  setModuleTitle,
  type LibraryLayout
} from '../core/libraryLayout';
import type { ModuleInfo } from '../core/models';
import { getActiveModules, withModuleTitles, type ResolvedPackView } from '../packs/packResolver';
import { copyExamSetting, readExamSettings, writeExamSetting, type ExamSetting } from '../storage/examPlans';
import { readLibraryLayout, writeLibraryLayout } from '../storage/libraryLayout';
import { focusSheet, openBottomSheet, type BottomSheet } from '../ui/bottomSheet';
import { button, el, toast } from '../ui/dom';
import { createUiIcon, iconNameForModule } from '../ui/icons';
import { moduleMeta } from '../ui/modulePresentation';

export interface HomeOrganizerOptions {
  context: ScreenContext;
  /** The home <main>; gets `is-organizing`, which hides everything but the heading row and the list. */
  screen: HTMLElement;
  heading: HTMLElement;
  list: HTMLElement;
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

function examChoiceLabel(setting: ExamSetting, now = new Date()): string {
  const [year, month, day] = setting.date.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((date.getTime() - today.getTime()) / 86_400_000);
  const when = days > 0 ? `${days}日後` : days === 0 ? '今日' : '終了';
  return `${month}月${day}日（${WEEKDAYS[date.getDay()]}）· ${when}`;
}

function textField(label: string, value: string, placeholder = ''): { field: HTMLLabelElement; input: HTMLInputElement } {
  const field = el('label', 'field-label sheet-field');
  const input = el('input', 'text-input');
  input.type = 'text';
  input.value = value;
  input.placeholder = placeholder;
  input.maxLength = MAX_LIBRARY_TITLE_LENGTH;
  input.autocomplete = 'off';
  field.append(el('span', '', label), input);
  return { field, input };
}

function choice(name: string, value: string, title: string, detail = '', checked = false): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = el('label', 'sheet-choice');
  const input = el('input');
  input.type = 'radio';
  input.name = name;
  input.value = value;
  input.checked = checked;
  const text = el('span', 'sheet-choice-text');
  text.append(el('strong', '', title));
  if (detail) text.append(el('small', '', detail));
  label.append(input, text);
  return { label, input };
}

function choiceGroup(legend: string, choices: HTMLElement[]): HTMLFieldSetElement {
  const group = el('fieldset', 'sheet-choices');
  group.append(el('legend', '', legend), ...choices);
  return group;
}

function sheetActions(cancelLabel: string, confirmLabel: string, confirmClass = 'btn primary'): {
  row: HTMLElement;
  cancel: HTMLButtonElement;
  confirm: HTMLButtonElement;
} {
  const row = el('div', 'sheet-actions');
  const cancel = button(cancelLabel, 'btn ghost');
  const confirm = button(confirmLabel, confirmClass);
  confirm.type = 'submit';
  row.append(cancel, confirm);
  return { row, cancel, confirm };
}

function sheetForm(sheet: BottomSheet, title: string, hint: string): HTMLFormElement {
  const form = el('form', 'sheet-form');
  form.noValidate = true;
  form.append(el('h2', 'sheet-title', title));
  if (hint) form.append(el('p', 'sheet-hint', hint));
  sheet.body.replaceChildren(form);
  return form;
}

/** Keeps a confirm button disabled while its name field is empty. */
function requireName(input: HTMLInputElement, confirm: HTMLButtonElement): void {
  const sync = () => {
    confirm.disabled = !cleanLibraryTitle(input.value);
  };
  input.addEventListener('input', sync);
  sync();
}

/**
 * Organize mode of the home shelf: select folders to merge them, open a module to rename or move it,
 * and rename or dissolve user folders. Changes are saved at once; 完了 re-renders home.
 */
export function openHomeOrganizer({ context, screen, heading, list }: HomeOrganizerOptions): void {
  const { root, catalog, navigation } = context;
  let layout = readLibraryLayout();
  const selected = new Set<string>();
  const visible = (view: ResolvedPackView) => getActiveModules(view).filter((module) => module.questionIds.length > 0);
  // Where each module lives without user folders: its pack folder, the target of 「元のフォルダ」.
  const packFolders = buildHomeFolders(catalog.packs, visible(catalog));
  const packFolderOf = (moduleId: string) => packFolders.find((folder) => folder.moduleIds.includes(moduleId));

  let view = catalog;
  let modulesById = new Map<string, ModuleInfo>();
  let folders: HomeFolder[] = [];
  function refresh(): void {
    view = withModuleTitles(catalog, layout.moduleTitles);
    const modules = visible(view);
    modulesById = new Map(modules.map((module) => [module.id, module]));
    folders = buildHomeFolders(view.packs, modules, layout);
    const ids = new Set(folders.filter((folder) => folder.moduleIds.length > 0).map((folder) => folder.id));
    for (const id of [...selected]) if (!ids.has(id)) selected.delete(id);
  }

  function save(next: LibraryLayout): boolean {
    if (!writeLibraryLayout(next)) {
      toast('整理した内容を保存できませんでした。');
      return false;
    }
    layout = readLibraryLayout();
    refresh();
    render();
    return true;
  }

  const nav = root.querySelector<HTMLElement>(':scope > .bottom-nav');
  if (nav) nav.hidden = true;
  const bar = el('div', 'organize-bar');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'フォルダの整理');
  const count = el('span', 'organize-count');
  count.setAttribute('aria-live', 'polite');
  const newFolder = button('新規フォルダ', 'btn ghost');
  const merge = button('統合する', 'btn primary');
  const barButtons = el('div', 'organize-bar-actions');
  barButtons.append(newFolder, merge);
  bar.append(count, barButtons);
  root.append(bar);
  newFolder.onclick = openNewFolderSheet;
  merge.onclick = openMergeSheet;

  const done = button('完了', 'btn primary organize-done');
  done.onclick = () => {
    bar.remove();
    if (nav) nav.hidden = false;
    navigation.home();
  };
  const titleBox = el('div', 'organize-title');
  const hint = el('p', 'organize-hint');
  // Two phrases, so a narrow screen wraps at the slash instead of mid-word.
  hint.append(el('span', '', '選んで統合／'), el('span', '', '教材を押して移動・改名'));
  titleBox.append(el('h2', 'home-section-heading', '教材を整理'), hint);
  heading.replaceChildren(titleBox, done);
  heading.classList.add('is-organizing');
  screen.classList.add('is-organizing');

  function syncBar(): void {
    count.replaceChildren(el('strong', '', String(selected.size)), document.createTextNode('件選択中'));
    merge.disabled = selected.size < 2;
  }

  function renderModuleRow(module: ModuleInfo, folder: HomeFolder): HTMLButtonElement {
    const meta = moduleMeta(module);
    const row = button('', 'organize-row');
    row.dataset.moduleId = module.id;
    row.setAttribute('aria-label', `${module.title} ${module.questionIds.length}問 移動・名前`);
    const icon = el('span', 'module-icon organize-row-icon');
    icon.style.setProperty('--deck-accent', meta.accent);
    icon.append(createUiIcon(iconNameForModule(module), 'deck-icon-svg'));
    const name = el('span', 'organize-row-name');
    name.append(el('strong', '', module.title), el('small', '', `${module.questionIds.length}問`));
    row.append(icon, name, el('span', 'organize-row-action', '移動・名前'));
    row.onclick = () => openModuleSheet(module, folder);
    return row;
  }

  function renderFolder(folder: HomeFolder): HTMLElement {
    const shell = el('section', 'folder-shell organize-shell');
    shell.dataset.folderId = folder.id;
    const head = el('div', 'folder-head organize-head');
    const pick = el('label', 'organize-pick');
    const check = el('input', 'organize-check');
    check.type = 'checkbox';
    check.checked = selected.has(folder.id);
    check.disabled = folder.moduleIds.length === 0;
    check.onchange = () => {
      if (check.checked) selected.add(folder.id);
      else selected.delete(folder.id);
      shell.classList.toggle('is-selected', check.checked);
      syncBar();
    };
    shell.classList.toggle('is-selected', check.checked);
    const titleBox = el('div', 'folder-titlebox');
    const kind = folder.kind === 'user' ? '自分のフォルダ' : '教材のフォルダ';
    titleBox.append(el('h2', '', folder.title), el('span', 'organize-folder-meta', `${kind} · ${folder.moduleIds.length}件`));
    pick.append(check, titleBox);
    head.append(pick);
    if (folder.kind === 'user') {
      const menu = button('…', 'organize-menu');
      menu.setAttribute('aria-label', `${folder.title}の操作`);
      menu.setAttribute('aria-haspopup', 'dialog');
      menu.onclick = () => openFolderMenu(folder);
      head.append(menu);
    }
    const rows = el('div', 'organize-rows');
    for (const moduleId of folder.moduleIds) {
      const module = modulesById.get(moduleId);
      if (module) rows.append(renderModuleRow(module, folder));
    }
    if (!folder.moduleIds.length) rows.append(el('p', 'organize-empty', '空のフォルダです。教材の「移動・名前」からここへ入れられます。'));
    shell.append(head, rows);
    return shell;
  }

  function render(): void {
    list.className = 'folder-list organize-list';
    list.replaceChildren(...folders.map(renderFolder));
    if (!folders.length) list.append(el('div', 'empty-state', '表示できる教材がありません。'));
    syncBar();
  }

  function focusModuleRow(moduleId: string): void {
    for (const row of list.querySelectorAll<HTMLElement>('.organize-row')) if (row.dataset.moduleId === moduleId) return row.focus();
  }

  function focusFolder(folderId: string): void {
    const shell = [...list.querySelectorAll<HTMLElement>('.organize-shell')].find((item) => item.dataset.folderId === folderId);
    const target = shell?.querySelector<HTMLElement>('.organize-check:not(:disabled), .organize-menu, .organize-row');
    target?.focus();
  }

  function openMergeSheet(): void {
    const sources = folders.filter((folder) => selected.has(folder.id) && folder.moduleIds.length > 0);
    if (sources.length < 2) return;
    const moduleIds = [...new Set(sources.flatMap((folder) => folder.moduleIds))];
    const sheet = openBottomSheet('フォルダを統合');
    const form = sheetForm(
      sheet,
      `${sources.length}つのフォルダを統合`,
      `${sources.map((folder) => `${folder.title}（${folder.moduleIds.length}件）`).join(' ＋ ')} ＝ ${moduleIds.length}件`
    );
    const name = textField('新しいフォルダ名', cleanLibraryTitle(sources.map((folder) => folder.title).join('・')));
    const settings = readExamSettings();
    const withExam = sources.filter((folder) => settings[folder.id]);
    const examChoices = [
      ...withExam.map((folder, index) =>
        choice('merge-exam', `copy:${folder.id}`, `${folder.title}の試験日`, examChoiceLabel(settings[folder.id]), index === 0)
      ),
      choice('merge-exam', 'new', '新しく設定する', '統合後に日付を選ぶ'),
      choice('merge-exam', 'none', '設定しない', '', withExam.length === 0)
    ];
    const actions = sheetActions('キャンセル', '統合する');
    form.append(
      name.field,
      choiceGroup(
        '試験日',
        examChoices.map((item) => item.label)
      ),
      el('p', 'sheet-note', '元のフォルダは空になるので表示されなくなります。「フォルダを解除」でいつでも元のフォルダに戻せます。学習履歴・復習予定はそのままです。'),
      actions.row
    );
    requireName(name.input, actions.confirm);
    actions.cancel.onclick = sheet.close;
    form.onsubmit = (event) => {
      event.preventDefault();
      const title = cleanLibraryTitle(name.input.value);
      if (!title) return name.input.focus();
      const exam = examChoices.find((item) => item.input.checked)?.input.value ?? 'none';
      const id = newUserFolderId([...folders.map((folder) => folder.id), ...layout.folders.map((folder) => folder.id)]);
      const mergedUserIds = sources.filter((folder) => folder.kind === 'user').map((folder) => folder.id);
      if (exam.startsWith('copy:')) copyExamSetting(exam.slice(5), id);
      if (!save(addUserFolder(layout, { id, title, moduleIds }, mergedUserIds))) {
        writeExamSetting(id, undefined);
        return;
      }
      // Pack folders keep their exam for when they come back; merged user folders are gone for good.
      for (const folderId of mergedUserIds) writeExamSetting(folderId, undefined);
      selected.clear();
      render();
      sheet.close();
      if (exam === 'new') {
        bar.remove();
        if (nav) nav.hidden = false;
        navigation.exam(id);
        return;
      }
      toast(`「${title}」にまとめました。`);
      focusFolder(id);
    };
    focusSheet(sheet);
  }

  function openModuleSheet(module: ModuleInfo, current: HomeFolder): void {
    const original = module.originalTitle ?? module.title;
    const packFolder = packFolderOf(module.id);
    const packId = view.modulePackIdById.get(module.id);
    const packTitle = (packId && view.packById.get(packId)?.title) || '教材';
    const sheet = openBottomSheet(`${module.title}を移動・名前変更`);
    const form = sheetForm(sheet, module.title, `${packTitle} · ${module.questionIds.length}問`);
    const name = textField('表示名', module.title, original);
    const targets = [
      ...(packFolder
        ? [
            choice(
              'module-folder',
              'pack',
              packFolder.title,
              current.kind === 'user' ? '元のフォルダ' : '元のフォルダ · 今のフォルダ',
              current.kind !== 'user'
            )
          ]
        : []),
      ...folders
        .filter((folder) => folder.kind === 'user')
        .map((folder) => choice('module-folder', `user:${folder.id}`, folder.title, folder.id === current.id ? '今のフォルダ' : '', folder.id === current.id)),
      choice('module-folder', 'new', '＋ 新しいフォルダ…')
    ];
    const newName = textField('新しいフォルダ名', '');
    newName.field.hidden = true;
    for (const target of targets)
      target.input.addEventListener('change', () => {
        newName.field.hidden = !targets.some((item) => item.input.value === 'new' && item.input.checked);
        if (!newName.field.hidden) newName.input.focus();
      });
    const actions = sheetActions('名前を戻す', '保存');
    actions.cancel.disabled = module.originalTitle === undefined;
    form.append(
      name.field,
      choiceGroup(
        '入れるフォルダ',
        targets.map((item) => item.label)
      ),
      newName.field,
      el('p', 'sheet-note', '表示名はこの端末の画面だけの名前です。教材ファイルや元のデータは書き換えません。'),
      actions.row
    );
    actions.cancel.onclick = () => {
      if (!save(setModuleTitle(layout, module.id, undefined))) return;
      sheet.close();
      toast(`「${original}」に戻しました。`);
      focusModuleRow(module.id);
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const target = targets.find((item) => item.input.checked)?.input.value ?? 'pack';
      let next = setModuleTitle(layout, module.id, name.input.value, original);
      if (target === 'new') {
        const title = cleanLibraryTitle(newName.input.value);
        if (!title) return newName.input.focus();
        const id = newUserFolderId([...folders.map((folder) => folder.id), ...layout.folders.map((folder) => folder.id)]);
        next = addUserFolder(next, { id, title, moduleIds: [module.id] });
      } else if (target === 'pack') {
        next = moveModule(next, module.id, undefined);
      } else if (target !== `user:${current.id}`) {
        next = moveModule(next, module.id, target.slice(5));
      }
      if (!save(next)) return;
      sheet.close();
      focusModuleRow(module.id);
    };
    focusSheet(sheet);
  }

  function openFolderMenu(folder: HomeFolder): void {
    const sheet = openBottomSheet(`${folder.title}の操作`);
    const showMenu = () => {
      sheet.body.replaceChildren();
      const menu = el('div', 'sheet-form');
      menu.append(el('h2', 'sheet-title', folder.title), el('p', 'sheet-hint', `自分のフォルダ · ${folder.moduleIds.length}件`));
      const rename = button('名前を変更', 'sheet-menu-item');
      const dissolve = button('フォルダを解除', 'sheet-menu-item danger');
      const cancel = button('閉じる', 'btn ghost sheet-close');
      rename.onclick = showRename;
      dissolve.onclick = showDissolve;
      cancel.onclick = sheet.close;
      menu.append(rename, dissolve, cancel);
      sheet.body.append(menu);
      rename.focus();
    };
    const showRename = () => {
      const form = sheetForm(sheet, 'フォルダ名を変更', '');
      const name = textField('フォルダ名', folder.title);
      const actions = sheetActions('キャンセル', '保存');
      form.append(name.field, actions.row);
      requireName(name.input, actions.confirm);
      actions.cancel.onclick = showMenu;
      form.onsubmit = (event) => {
        event.preventDefault();
        const title = cleanLibraryTitle(name.input.value);
        if (!title) return name.input.focus();
        if (!save(renameUserFolder(layout, folder.id, title))) return;
        sheet.close();
        focusFolder(folder.id);
      };
      name.input.focus();
      name.input.select();
    };
    const showDissolve = () => {
      const form = sheetForm(sheet, `「${folder.title}」を解除しますか？`, '');
      const actions = sheetActions('キャンセル', '解除する', 'btn primary danger');
      form.append(
        el('p', 'sheet-note', '中の教材は元のフォルダに戻ります。学習履歴・復習予定はそのままです。このフォルダの試験日の設定は消えます。'),
        actions.row
      );
      actions.cancel.onclick = showMenu;
      form.onsubmit = (event) => {
        event.preventDefault();
        const moduleIds = folder.moduleIds;
        if (!save(dissolveUserFolder(layout, folder.id))) return;
        writeExamSetting(folder.id, undefined);
        sheet.close();
        toast(`「${folder.title}」を解除しました。`);
        if (moduleIds[0]) focusModuleRow(moduleIds[0]);
      };
      actions.cancel.focus();
    };
    showMenu();
  }

  function openNewFolderSheet(): void {
    const sheet = openBottomSheet('新しいフォルダ');
    const form = sheetForm(sheet, '新しいフォルダ', '空のフォルダを作ります。教材の「移動・名前」から入れられます。');
    const name = textField('フォルダ名', '');
    const actions = sheetActions('キャンセル', '作成');
    form.append(name.field, actions.row);
    requireName(name.input, actions.confirm);
    actions.cancel.onclick = sheet.close;
    form.onsubmit = (event) => {
      event.preventDefault();
      const title = cleanLibraryTitle(name.input.value);
      if (!title) return name.input.focus();
      const id = newUserFolderId([...folders.map((folder) => folder.id), ...layout.folders.map((folder) => folder.id)]);
      if (!save(addUserFolder(layout, { id, title, moduleIds: [] }))) return;
      sheet.close();
      focusFolder(id);
    };
    focusSheet(sheet);
  }

  refresh();
  render();
  done.focus();
}
