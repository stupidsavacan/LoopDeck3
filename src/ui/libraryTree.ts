import { buildHomeFolders } from '../core/homeFolders';
import { dueTodayByModule, indexCardsByQuestion, moduleMastery } from '../core/mastery';
import type { ReviewCard } from '../core/models';
import { activeReviewCards } from '../core/todayPlan';
import { getActiveModules, getActiveQuestions, type ResolvedPackView } from '../packs/packResolver';
import { readLibraryLayout } from '../storage/libraryLayout';
import { button, el } from './dom';
import { createUiIcon, iconNameForModule } from './icons';
import { moduleMeta } from './modulePresentation';

/** Folder ids the learner left open in the sidebar; missing means nothing was chosen yet. */
const OPEN_FOLDERS_KEY = 'loopdeck3.sidebar.open-folders';

export interface LibraryTreeOptions {
  catalog: ResolvedPackView;
  /** The module on screen: its folder opens and the row is marked. */
  currentModuleId?: string;
  openModule(moduleId: string): void;
  openToday(): void;
  loadCards(): Promise<ReviewCard[]>;
}

function readOpenFolders(): Set<string> | undefined {
  try {
    const raw = localStorage.getItem(OPEN_FOLDERS_KEY);
    const ids: unknown = raw ? JSON.parse(raw) : undefined;
    return Array.isArray(ids) ? new Set(ids.filter((id): id is string => typeof id === 'string')) : undefined;
  } catch {
    return undefined;
  }
}

function writeOpenFolders(ids: string[]): void {
  try {
    localStorage.setItem(OPEN_FOLDERS_KEY, JSON.stringify(ids));
  } catch {
    // Private mode or a full quota: the tree still works, it just forgets.
  }
}

/**
 * Every folder of the library as a collapsible list, for the wide sidebar (PC) and the module's list pane
 * (iPad landscape). Folders stay as the learner left them; the folder of the module on screen always opens.
 * Only the folder area scrolls, so a long library never pushes the main navigation away.
 */
export function renderLibraryTree(options: LibraryTreeOptions): HTMLElement {
  const visible = getActiveModules(options.catalog).filter((module) => module.questionIds.length > 0);
  const byId = new Map(visible.map((module) => [module.id, module]));
  const folders = buildHomeFolders(options.catalog.packs, visible, readLibraryLayout()).filter((folder) =>
    folder.moduleIds.some((id) => byId.has(id))
  );
  const stored = readOpenFolders();

  const tree = el('section', 'library-tree');
  tree.setAttribute('aria-label', '教材フォルダ');
  const today = button('今日のループを始める', 'library-tree-today');
  today.onclick = options.openToday;
  const scroller = el('div', 'library-tree-scroll');
  tree.append(today, el('p', 'library-tree-heading', '教材'), scroller);

  const groups: { id: string; items: HTMLElement }[] = [];
  const rows = new Map<string, HTMLElement>();
  const folderBadges: { moduleIds: string[]; badge: HTMLElement }[] = [];
  let currentRow: HTMLElement | undefined;

  folders.forEach((folder, index) => {
    const moduleIds = folder.moduleIds.filter((id) => byId.has(id));
    const holdsCurrent = Boolean(options.currentModuleId && moduleIds.includes(options.currentModuleId));
    const open = holdsCurrent || (stored ? stored.has(folder.id) : !options.currentModuleId && index === 0);

    const group = el('div', 'library-tree-folder');
    const head = button('', 'library-tree-folder-head');
    head.setAttribute('aria-expanded', String(open));
    const badge = el('span', 'library-tree-due');
    badge.hidden = true;
    head.append(
      el('span', 'library-tree-chevron'),
      el('span', 'library-tree-folder-title', folder.title),
      badge,
      el('span', 'library-tree-count', String(moduleIds.length))
    );
    const items = el('div', 'library-tree-items');
    items.hidden = !open;
    head.onclick = () => {
      items.hidden = !items.hidden;
      head.setAttribute('aria-expanded', String(!items.hidden));
      writeOpenFolders(groups.filter((entry) => !entry.items.hidden).map((entry) => entry.id));
    };

    for (const id of moduleIds) {
      const module = byId.get(id)!;
      const current = id === options.currentModuleId;
      const row = button('', current ? 'library-tree-item is-current' : 'library-tree-item');
      row.style.setProperty('--deck-accent', moduleMeta(module).accent);
      if (current) {
        row.setAttribute('aria-current', 'page');
        currentRow = row;
      }
      const mark = el('span', 'library-tree-mark');
      mark.append(createUiIcon(iconNameForModule(module), 'library-tree-svg'));
      const text = el('span', 'library-tree-text');
      text.append(el('strong', '', module.title), el('small', 'library-tree-meta', `${module.questionIds.length}問`));
      const due = el('span', 'library-tree-due');
      due.hidden = true;
      row.append(mark, text, due);
      row.onclick = () => {
        if (!current) options.openModule(id);
      };
      rows.set(id, row);
      items.append(row);
    }
    group.append(head, items);
    scroller.append(group);
    groups.push({ id: folder.id, items });
    folderBadges.push({ moduleIds, badge });
  });

  // Keep the module on screen in view when the library is longer than the window.
  if (currentRow) {
    const row = currentRow;
    requestAnimationFrame(() => {
      if (row.isConnected && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
    });
  }

  // Mastery and today's reviews arrive later; the tree is usable without them.
  void Promise.resolve()
    .then(options.loadCards)
    .then((cards) => {
      if (!tree.isConnected) return;
      const questionsById = new Map(getActiveQuestions(options.catalog).map((question) => [question.id, question]));
      const active = activeReviewCards(cards, questionsById);
      const byQuestion = indexCardsByQuestion(active);
      const due = dueTodayByModule(active, new Date());
      for (const [id, row] of rows) {
        const module = byId.get(id)!;
        const meta = row.querySelector('.library-tree-meta');
        if (meta) meta.textContent = `${module.questionIds.length}問 ・ 習熟 ${Math.round(moduleMastery(module, byQuestion).ratio * 100)}%`;
        showDue(row.querySelector<HTMLElement>(':scope > .library-tree-due'), due.get(id) ?? 0);
      }
      for (const { moduleIds, badge } of folderBadges) {
        showDue(badge, moduleIds.reduce((sum, id) => sum + (due.get(id) ?? 0), 0));
      }
    })
    .catch(() => {
      // Numbers are a summary only.
    });

  return tree;
}

function showDue(badge: HTMLElement | null, count: number): void {
  if (!badge) return;
  badge.hidden = count === 0;
  badge.textContent = count ? `復習 ${count}` : '';
}
