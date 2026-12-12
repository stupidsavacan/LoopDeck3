import { version } from '../../package.json';
import type { Navigation, ScreenContext } from '../app/context';
import { currentStreak } from '../core/analyticsEngine';
import { endOfLocalCalendarDay, startOfLocalCalendarDay } from '../core/calendarDay';
import { buildExamPlan, examCountdownLabel, examFolders, examLoopOptions, nearestExamPlan } from '../core/examPlan';
import { indexCardsByQuestion, moduleMastery } from '../core/mastery';
import type { Attempt, ModuleInfo, ReviewCard } from '../core/models';
import { activeReviewCards, buildTodayPlan } from '../core/todayPlan';
import { buildWeeklyRecap, weekStartOf } from '../core/weeklyRecap';
import { getActiveModules, getActiveQuestions } from '../packs/packResolver';
import { readExamSettings } from '../storage/examPlans';
import { listStoredSessionSummaries, type StoredSessionSummary } from '../storage/sessionStorage';
import { button, clear, el } from '../ui/dom';
import { createUiIcon, iconNameForModule } from '../ui/icons';
import { moduleMeta } from '../ui/modulePresentation';
import { renderTodayHero, renderTodayHeroLoading } from '../ui/todayHero';
import { openWeeklyStory } from '../ui/weeklyStory';
import { buildHomeFolders, homeModuleMatches, type HomeFolder } from '../core/homeFolders';
import { openHomeOrganizer } from './homeOrganizer';
import { readLibraryLayout } from '../storage/libraryLayout';
import {
  AUTO_RESUME_KEY,
  LAST_MODULE_KEY as HOME_LAST_MODULE_KEY,
  LIBRARY_VIEW_KEY,
  TODAY_MODULE_ID,
  WEEKLY_SEEN_KEY
} from '../storage/libraryState';
const HOME_IN_PLAYER_KEY = 'loopdeck3.library.in-player';
const FOLDER_STATE_PREFIX = 'loopdeck3.library.folders.';

function safeGetStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable in some embedded contexts.
  }
}

function moduleMatches(module: ModuleInfo, query: string): boolean {
  return homeModuleMatches(module, query, moduleMeta(module));
}

function folderStateKey(folder: HomeFolder): string {
  return FOLDER_STATE_PREFIX + JSON.stringify([folder.kind, folder.id]);
}

function folderOpen(folder: HomeFolder): boolean {
  const stored = safeGetStorage(folderStateKey(folder));
  return stored !== '0';
}

function setFolderOpen(folder: HomeFolder, open: boolean): void {
  safeSetStorage(folderStateKey(folder), open ? '1' : '0');
}

function displayTags(module: ModuleInfo): string[] {
  const meta = moduleMeta(module);
  return [...meta.tags, `${module.questionIds.length}問`].slice(0, 5);
}

/** Spines at or above this mastery get the gold edge. */
const MASTERED_SPINE_RATIO = 0.9;

interface ModuleProgress {
  ratio: number;
  dueToday: number;
  lastStudied?: string;
}

type LibraryView = 'list' | 'cards' | 'shelf';
const LIBRARY_VIEW_LABELS: Record<LibraryView, string> = { list: '一覧', cards: 'カード', shelf: '背表紙' };
/** The wide layouts (PC, iPad landscape) open on the table; phones keep the cards. */
const WIDE_LAYOUT_QUERY = '(min-width: 1024px)';

function initialLibraryView(): LibraryView {
  const stored = safeGetStorage(LIBRARY_VIEW_KEY);
  if (stored === 'shelf' || stored === 'list' || stored === 'cards') return stored;
  return typeof matchMedia === 'function' && matchMedia(WIDE_LAYOUT_QUERY).matches ? 'list' : 'cards';
}

function lastStudiedByModule(attempts: Attempt[]): Map<string, string> {
  const latest = new Map<string, string>();
  for (const attempt of attempts) {
    const previous = latest.get(attempt.moduleId);
    if (!previous || attempt.answeredAt > previous) latest.set(attempt.moduleId, attempt.answeredAt);
  }
  return latest;
}

function relativeTime(savedAt: string, now: Date): string {
  const time = Date.parse(savedAt);
  if (!Number.isFinite(time)) return '';
  if (time >= startOfLocalCalendarDay(now)) {
    const saved = new Date(time);
    return `今日 ${saved.getHours()}:${String(saved.getMinutes()).padStart(2, '0')}`;
  }
  const days = Math.ceil((startOfLocalCalendarDay(now) - time) / 86_400_000);
  return days <= 1 ? '昨日' : `${days}日前`;
}

function dueTodayByModule(cards: ReviewCard[], now: Date): Map<string, number> {
  const end = endOfLocalCalendarDay(now);
  const questionsByModule = new Map<string, Set<string>>();
  for (const card of cards) {
    if (card.suspended || card.state === 'suspended' || !card.dueAt || Date.parse(card.dueAt) > end) continue;
    const ids = questionsByModule.get(card.moduleId) ?? new Set<string>();
    ids.add(card.questionId);
    questionsByModule.set(card.moduleId, ids);
  }
  return new Map([...questionsByModule].map(([moduleId, ids]) => [moduleId, ids.size]));
}

/** Diagnostics stay on home; materials, data and PDF worksheets live in the 教材 tab. */
function renderHomeTools(navigation: Navigation): HTMLElement[] {
  const diagnostics = button(`LoopDeck3 v${version} · 診断`, 'version-trigger');
  diagnostics.onclick = navigation.debugLog;
  return [diagnostics];
}

function renderShortcutHelp(): HTMLElement {
  const help = el('section', 'home-shortcuts');
  help.setAttribute('aria-label', 'キーボード操作');
  for (const [key, label] of [
    ['Enter', '今日のループを始める'],
    ['/', '教材を検索'],
    ['R', '復習を始める']
  ] as const) {
    help.append(el('kbd', '', key), el('span', '', label));
  }
  return help;
}

function renderPlanCard(review: number, fresh: number, minutes: number, onReview: () => void): HTMLElement {
  const card = el('section', 'home-aside-card home-plan-card');
  card.append(el('h2', '', '今日の予定'));
  const stats = el('div', 'home-plan-stats');
  for (const [label, value, unit, tone] of [
    ['復習待ち', review, '', 'due'],
    ['新出', fresh, '', 'fresh'],
    ['目安', minutes, '分', 'time']
  ] as const) {
    const stat = el('div', `home-plan-stat is-${tone}`);
    const number = el('strong', '', String(value));
    if (unit) number.append(el('small', '', unit));
    stat.append(el('span', '', label), number);
    stats.append(stat);
  }
  const action = button('復習を始める', 'home-aside-action');
  action.onclick = onReview;
  card.append(stats, action);
  return card;
}

export function renderHomeScreen(context: ScreenContext): void {
  const { root, catalog: packView } = context;
  const { module: onOpenModule } = context.navigation;

  clear(root);
  safeSetStorage(HOME_IN_PLAYER_KEY, '0');
  let query = '';

  const visibleModules = getActiveModules(packView).filter((module) => module.questionIds.length > 0);
  const modulesById = new Map(visibleModules.map((module) => [module.id, module]));
  const layout = readLibraryLayout();
  const homeFolders = buildHomeFolders(packView.packs, visibleModules, layout);

  const screen = el('main', 'screen home-screen');
  let hero = renderTodayHeroLoading();
  const resumeSlot = el('div', 'resume-slot');
  const weeklySlot = el('div', 'resume-slot weekly-slot');
  // Wide layouts give these their own column; on phones the aside dissolves into the page flow.
  const aside = el('aside', 'home-aside');
  aside.setAttribute('aria-label', '今日の予定と最近の記録');
  const planSlot = el('div', 'home-aside-slot');
  const mistakesSlot = el('div', 'home-aside-slot');
  aside.append(resumeSlot, weeklySlot, planSlot, mistakesSlot, renderShortcutHelp());
  let view: LibraryView = initialLibraryView();
  const shelfHeading = el('div', 'home-section-row');
  const viewToggle = el('div', 'library-view-toggle');
  viewToggle.setAttribute('role', 'group');
  viewToggle.setAttribute('aria-label', '教材の表示');
  const viewButtons = (['list', 'cards', 'shelf'] as const).map((value) => {
    const option = button(LIBRARY_VIEW_LABELS[value], 'library-view-option');
    option.onclick = () => {
      view = value;
      safeSetStorage(LIBRARY_VIEW_KEY, value);
      syncViewButtons();
      renderList();
    };
    return [value, option] as const;
  });
  function syncViewButtons(): void {
    for (const [value, option] of viewButtons) option.setAttribute('aria-pressed', String(value === view));
  }
  syncViewButtons();
  viewToggle.append(...viewButtons.map(([, option]) => option));
  const organize = button('整理', 'library-organize');
  organize.setAttribute('aria-label', '教材とフォルダを整理');
  organize.onclick = () => openHomeOrganizer({ context, screen, heading: shelfHeading, list });
  const shelfActions = el('div', 'home-section-actions');
  shelfActions.id = 'home-shelf-actions';
  shelfActions.append(viewToggle, organize);
  // On phones the view switch and 整理 fold behind one button; wider screens keep them in the row.
  const shelfMenu = button('表示・整理', 'home-shelf-menu');
  shelfMenu.setAttribute('aria-expanded', 'false');
  shelfMenu.setAttribute('aria-controls', shelfActions.id);
  shelfMenu.onclick = () => {
    const open = shelfMenu.getAttribute('aria-expanded') !== 'true';
    shelfMenu.setAttribute('aria-expanded', String(open));
    shelfHeading.classList.toggle('menu-open', open);
  };
  shelfHeading.append(el('h2', 'home-section-heading', '自分で選ぶ'), shelfMenu, shelfActions);
  const progressByModule = new Map<string, ModuleProgress>();
  const examLabels = new Map<string, string>();
  const progressNodes = new Map<string, HTMLElement[]>();

  const toolbar = el('div', 'toolbar');
  const search = el('input', 'search');
  search.placeholder = '教材を検索';
  search.autocomplete = 'off';
  search.setAttribute('aria-label', '教材を検索');
  toolbar.append(search);

  const list = el('section', 'folder-list');
  list.setAttribute('aria-label', '教材一覧');

  function fillProgress(node: HTMLElement, moduleId: string): void {
    const progress = progressByModule.get(moduleId);
    if (!progress) return;
    const percent = Math.round(progress.ratio * 100);
    if (node.classList.contains('module-row')) {
      const mastery = node.querySelector<HTMLElement>('.module-row-mastery');
      if (mastery) {
        mastery.style.setProperty('--mastery', `${percent}%`);
        mastery.querySelector('.module-row-percent')!.textContent = `${percent}%`;
      }
      const last = node.querySelector('.module-row-last');
      if (last) last.textContent = progress.lastStudied ? relativeTime(progress.lastStudied, new Date()) : '未学習';
      const due = node.querySelector<HTMLElement>('.module-row-due');
      if (due) {
        due.textContent = progress.dueToday ? `${progress.dueToday}問 待ち` : '—';
        due.classList.toggle('has-due', progress.dueToday > 0);
      }
      return;
    }
    if (node.classList.contains('module-spine')) {
      node.style.setProperty('--mastery', `${percent}%`);
      node.classList.toggle('is-mastered', progress.ratio >= MASTERED_SPINE_RATIO);
      node.setAttribute('aria-label', `${node.dataset.title ?? ''} ${node.dataset.count ?? ''}問 習熟${percent}%`);
      return;
    }
    const bar = el('span', 'module-progress-bar');
    const fill = el('span', 'module-progress-fill');
    fill.style.width = `${percent}%`;
    bar.append(fill);
    const label = el('span', 'module-progress-label', `習熟 ${percent}%`);
    if (progress.dueToday) label.append(el('b', '', ` · 復習 ${progress.dueToday}問`));
    node.replaceChildren(bar, label);
    node.hidden = false;
  }

  function openModule(moduleId: string): void {
    safeSetStorage(HOME_LAST_MODULE_KEY, moduleId);
    safeSetStorage(HOME_IN_PLAYER_KEY, '1');
    onOpenModule(moduleId);
  }

  function renderModuleCard(module: ModuleInfo): HTMLButtonElement {
    const meta = moduleMeta(module);
    const card = el('button', 'module-card ready');
    card.type = 'button';
    card.style.setProperty('--deck-accent', meta.accent);
    card.onclick = () => openModule(module.id);

    const top = el('div', 'card-top');
    const icon = el('div', 'module-icon');
    icon.append(createUiIcon(iconNameForModule(module), 'deck-icon-svg'));
    const title = el('div', 'title');
    title.append(el('h2', '', module.title), el('div', 'subtitle', meta.subtitle));
    top.append(icon, title);

    const tags = el('div', 'tags');
    for (const tag of displayTags(module)) tags.append(el('span', 'tag', tag));

    const progress = el('div', 'module-progress');
    progress.hidden = true;
    progressNodes.set(module.id, [...(progressNodes.get(module.id) ?? []).filter((node) => screen.contains(node)), progress]);
    fillProgress(progress, module.id);

    const count = el('span', 'module-card-count', `${module.questionIds.length}問`);
    card.append(top, count, el('p', 'desc', meta.description), tags, progress);
    return card;
  }

  /** A book spine: thickness follows the question count, the bottom band fills with mastery. */
  function renderModuleSpine(module: ModuleInfo): HTMLButtonElement {
    const meta = moduleMeta(module);
    const count = module.questionIds.length;
    const spine = el('button', 'module-spine');
    spine.type = 'button';
    spine.dataset.title = module.title;
    spine.dataset.count = String(count);
    spine.setAttribute('aria-label', `${module.title} ${count}問`);
    spine.style.setProperty('--deck-accent', meta.accent);
    spine.style.setProperty('--spine-width', `${Math.round(Math.min(84, Math.max(48, 32 + count / 5)))}px`);
    spine.onclick = () => openModule(module.id);
    spine.append(el('span', 'module-spine-title', module.title), el('span', 'module-spine-band'));
    progressNodes.set(module.id, [...(progressNodes.get(module.id) ?? []).filter((node) => screen.contains(node)), spine]);
    fillProgress(spine, module.id);
    return spine;
  }

  /** One table row: the wide layouts compare decks side by side instead of scanning cards. */
  function renderModuleRow(module: ModuleInfo): HTMLButtonElement {
    const meta = moduleMeta(module);
    const row = el('button', 'module-row');
    row.type = 'button';
    row.style.setProperty('--deck-accent', meta.accent);
    row.onclick = () => openModule(module.id);
    const name = el('span', 'module-row-name');
    const icon = el('span', 'module-row-icon');
    icon.append(createUiIcon(iconNameForModule(module), 'module-row-svg'));
    const title = el('span', 'module-row-title');
    title.append(el('strong', '', module.title), el('small', '', meta.subtitle));
    name.append(icon, title);
    const mastery = el('span', 'module-row-mastery');
    mastery.append(el('span', 'module-row-bar'), el('span', 'module-row-percent', '—'));
    row.append(
      name,
      el('span', 'module-row-count', `${module.questionIds.length}問`),
      mastery,
      el('span', 'module-row-last', '—'),
      el('span', 'module-row-due', '—')
    );
    progressNodes.set(module.id, [...(progressNodes.get(module.id) ?? []).filter((node) => screen.contains(node)), row]);
    fillProgress(row, module.id);
    return row;
  }

  function renderRowHeader(): HTMLElement {
    const head = el('div', 'module-row-head');
    head.setAttribute('aria-hidden', 'true');
    for (const label of ['教材', '問題数', '習熟', '最終学習', '次の復習']) head.append(el('span', '', label));
    return head;
  }

  function renderSearchResults(modules: ModuleInfo[]): void {
    clear(list);
    list.className = view === 'list' ? 'module-table search-grid' : 'module-grid search-grid';
    if (view === 'list' && modules.length) list.append(renderRowHeader());
    for (const module of modules) list.append(view === 'list' ? renderModuleRow(module) : renderModuleCard(module));
    if (!modules.length) {
      list.append(el('div', 'empty-state', '該当する教材がありません。'));
    }
  }

  function renderFolder(folder: HomeFolder): HTMLElement | undefined {
    const modules = folder.moduleIds.map((id) => modulesById.get(id)).filter((module): module is ModuleInfo => Boolean(module));
    if (!modules.length) return undefined;

    const isOpen = folderOpen(folder);
    const shell = el('section', 'folder-shell');
    const head = button('', 'folder-head');
    head.setAttribute('aria-expanded', String(isOpen));
    const titleBox = el('div', 'folder-titlebox');
    titleBox.append(el('h2', '', folder.title), el('p', '', folder.description));
    const folderTags = el('div', 'folder-tags');
    for (const tag of folder.tags) folderTags.append(el('span', '', tag));
    titleBox.append(folderTags);
    head.append(titleBox, el('div', 'folder-count', `${modules.length}件`));
    const exam = renderFolderExam(folder);

    const shelf = view === 'shelf';
    const table = view === 'list';
    const content = el('div', `${isOpen ? 'folder-content open' : 'folder-content'}${shelf ? ' shelf' : ''}${table ? ' module-table' : ''}`);
    if (isOpen && table) content.append(renderRowHeader());
    if (isOpen)
      for (const module of modules) content.append(shelf ? renderModuleSpine(module) : table ? renderModuleRow(module) : renderModuleCard(module));
    head.onclick = () => {
      setFolderOpen(folder, !isOpen);
      renderList();
    };
    shell.append(head, exam, content);
    return shell;
  }

  const examSlots = new Map<string, HTMLElement>();

  function renderFolderExam(folder: HomeFolder): HTMLElement {
    const link = button('', 'folder-exam');
    link.onclick = () => context.navigation.exam(folder.id);
    examSlots.set(folder.id, link);
    fillFolderExam(folder.id);
    return link;
  }

  function fillFolderExam(folderId: string): void {
    const link = examSlots.get(folderId);
    if (!link) return;
    const label = examLabels.get(folderId);
    link.textContent = label ?? '試験日を設定';
    link.classList.toggle('has-exam', Boolean(label));
  }

  function renderList(): void {
    const modules = visibleModules.filter((module) => moduleMatches(module, query));
    if (query.trim()) {
      renderSearchResults(modules);
      return;
    }

    clear(list);
    list.className = 'folder-list';
    for (const folder of homeFolders) {
      const folderNode = renderFolder(folder);
      if (folderNode) list.append(folderNode);
    }

    if (!list.childElementCount) {
      list.append(el('div', 'empty-state', '表示できる教材がありません。'));
    }
  }

  search.addEventListener('input', () => {
    query = search.value;
    renderList();
  });

  function renderResumeBanner(summary: StoredSessionSummary, now: Date): void {
    const module = modulesById.get(summary.moduleId);
    if (!module) return;
    const banner = button('', 'resume-banner');
    const icon = el('span', 'resume-banner-icon');
    icon.append(createUiIcon('arrowRight', 'resume-banner-svg'));
    const text = el('span', 'resume-banner-text');
    text.append(
      el('strong', '', `中断中：${module.title}`),
      el('span', '', [`${summary.index + 1} / ${summary.total}`, relativeTime(summary.savedAt, now)].filter(Boolean).join(' · '))
    );
    banner.append(icon, text, el('span', 'resume-banner-action', '続きから'));
    banner.onclick = () => {
      try {
        sessionStorage.setItem(AUTO_RESUME_KEY, module.id);
      } catch {
        // Without the flag the module screen still shows its resume button.
      }
      openModule(module.id);
    };
    resumeSlot.replaceChildren(banner);
  }

  /** The last few questions answered wrong, newest first, one entry per question. */
  function renderRecentMistakes(attempts: Attempt[], questionsById: Map<string, { prompt: string }>): void {
    const seen = new Set<string>();
    const recent: Attempt[] = [];
    for (const attempt of [...attempts].sort((a, b) => (a.answeredAt < b.answeredAt ? 1 : -1))) {
      if (attempt.result !== 'wrong' || seen.has(attempt.questionId)) continue;
      if (!modulesById.has(attempt.moduleId) || !questionsById.has(attempt.questionId)) continue;
      seen.add(attempt.questionId);
      recent.push(attempt);
      if (recent.length === 3) break;
    }
    if (!recent.length) {
      mistakesSlot.replaceChildren();
      return;
    }
    const card = el('section', 'home-aside-card home-mistakes-card');
    card.append(el('h2', '', '最近まちがえた'));
    for (const attempt of recent) {
      const item = button('', 'home-mistake');
      item.append(
        el('strong', '', questionsById.get(attempt.questionId)!.prompt),
        el('span', '', modulesById.get(attempt.moduleId)!.title)
      );
      item.onclick = () => openModule(attempt.moduleId);
      card.append(item);
    }
    mistakesSlot.replaceChildren(card);
  }

  // Keyboard: / searches, Enter starts today's loop, R opens review. Typing keeps its keys.
  const handleShortcut = (event: KeyboardEvent) => {
    if (!screen.isConnected) {
      document.removeEventListener('keydown', handleShortcut);
      return;
    }
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.matches('input, textarea, select, [contenteditable], button, a, summary')) return;
    if (document.querySelector('dialog[open]') || screen.classList.contains('is-organizing')) return;
    if (event.key === '/') {
      event.preventDefault();
      search.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      context.navigation.today();
    } else if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      context.navigation.review();
    }
  };
  document.addEventListener('keydown', handleShortcut);

  async function loadStudyState(): Promise<void> {
    const [attempts, cards] = await Promise.all([context.store.getAttempts(), context.store.getReviewCards()]);
    if (!context.isCurrent()) return;
    const now = new Date();
    const questions = getActiveQuestions(packView);
    const activeCards = activeReviewCards(cards, new Map(questions.map((question) => [question.id, question])));
    const cardsByQuestion = indexCardsByQuestion(activeCards);
    const folders = examFolders(packView.packs, visibleModules, layout);
    const examSettings = readExamSettings();
    for (const folder of folders) {
      const setting = examSettings[folder.id];
      if (!setting) continue;
      const examPlan = buildExamPlan(folder, setting, cardsByQuestion, now);
      if (examPlan.daysLeft >= 0) examLabels.set(folder.id, examPlan.daysLeft === 0 ? '試験は今日' : `試験まで ${examPlan.daysLeft}日`);
    }
    for (const folderId of examSlots.keys()) fillFolderExam(folderId);
    const nearest = nearestExamPlan(folders, examSettings, cardsByQuestion, now);
    const plan = buildTodayPlan({
      questions,
      modules: visibleModules,
      cards: activeCards,
      attempts,
      focusModuleId: safeGetStorage(HOME_LAST_MODULE_KEY) ?? undefined,
      ...examLoopOptions(nearest),
      now
    });
    const saved = listStoredSessionSummaries().filter((summary) => summary.index < summary.total);
    const today = saved.find(
      (summary) => summary.moduleId === TODAY_MODULE_ID && Date.parse(summary.savedAt) >= startOfLocalCalendarDay(now)
    );
    const next = renderTodayHero({
      now,
      streak: currentStreak(attempts, now),
      done: plan.answeredToday,
      reviewCount: plan.review.length,
      freshCount: plan.fresh.length,
      focusTitle: plan.focusModule?.title,
      estimatedMinutes: plan.estimatedMinutes,
      resume: today ? { index: today.index, total: today.total } : undefined,
      examLabel: nearest ? examCountdownLabel(nearest) : undefined,
      onExam: nearest ? () => context.navigation.exam(nearest.folder.id) : undefined,
      onStart: context.navigation.today
    });
    hero.replaceWith(next);
    hero = next;
    planSlot.replaceChildren(renderPlanCard(plan.review.length, plan.fresh.length, plan.estimatedMinutes, context.navigation.review));
    renderRecentMistakes(attempts, new Map(questions.map((question) => [question.id, question])));

    const latest = saved
      .filter((summary) => summary.moduleId !== TODAY_MODULE_ID && modulesById.has(summary.moduleId))
      .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))[0];
    if (latest) renderResumeBanner(latest, now);

    // Once per week, offer the recap of the week that just ended.
    const lastWeek = weekStartOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7));
    const recap = buildWeeklyRecap(attempts, visibleModules, new Map(questions.map((question) => [question.id, question])), lastWeek);
    if (recap.answered > 0 && safeGetStorage(WEEKLY_SEEN_KEY) !== recap.weekStart) {
      const offer = button('', 'resume-banner weekly-banner');
      const icon = el('span', 'resume-banner-icon weekly-banner-icon');
      icon.append(createUiIcon('chart', 'resume-banner-svg'));
      const text = el('span', 'resume-banner-text');
      text.append(el('strong', '', '先週のふりかえり'), el('span', '', `${recap.studyDays}日学習 · ${recap.answered}問`));
      offer.append(icon, text, el('span', 'resume-banner-action', '見る'));
      offer.onclick = () => {
        safeSetStorage(WEEKLY_SEEN_KEY, recap.weekStart);
        weeklySlot.replaceChildren();
        openWeeklyStory(recap, '先週のあなた');
      };
      weeklySlot.replaceChildren(offer);
    }

    const due = dueTodayByModule(activeCards, now);
    const lastStudied = lastStudiedByModule(attempts);
    for (const module of visibleModules) {
      progressByModule.set(module.id, {
        ratio: moduleMastery(module, cardsByQuestion).ratio,
        dueToday: due.get(module.id) ?? 0,
        lastStudied: lastStudied.get(module.id)
      });
    }
    for (const [moduleId, nodes] of progressNodes) for (const node of nodes) if (screen.contains(node)) fillProgress(node, moduleId);
  }

  screen.append(hero, aside, shelfHeading, toolbar, list, ...renderHomeTools(context.navigation));
  root.append(screen);
  renderList();
  void loadStudyState().catch(() => {
    if (!context.isCurrent()) return;
    hero.classList.remove('is-loading');
    hero.removeAttribute('aria-busy');
    const line = hero.querySelector('.today-plan');
    if (line) line.textContent = '今日の計画を読み込めませんでした。下の棚から教材を選べます。';
  });
}
