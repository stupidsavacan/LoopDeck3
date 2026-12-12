import { getUnresolvedMistakeIds } from '../core/unresolvedMistakes';
import type { ScreenContext } from '../app/context';
import { encodeStudyCategory } from '../core/studyCategory';
import { buildQuizAnswerSources } from '../core/reviewPersistence';
import type { ModuleInfo, StudySettings } from '../core/models';

/** From this width the module shows its conditions and start panel side by side, with no sheet. */
const WIDE_LAYOUT_QUERY = '(min-width: 1024px)';
import { canAutoReverseQuestion, getModuleStudyQuestionModes, getStudyQuestionModeLabel } from '../core/questionPresentation';
import {
  buildRangeOptions,
  createSession,
  filterStudyQuestions,
  listQuestionCategories,
  missedSessionQuestions,
  restartSession,
  selectSessionQuestions,
  type QuizSession
} from '../core/sessionEngine';
import { summarizeReviewSchedule } from '../core/scheduler';
import { getActiveModules, getModuleById, getQuestionsForModule } from '../packs/packResolver';
import { buildHomeFolders } from '../core/homeFolders';
import { indexCardsByQuestion, moduleMastery } from '../core/mastery';
import { endOfLocalCalendarDay, startOfLocalCalendarDay } from '../core/calendarDay';
import { readLibraryLayout } from '../storage/libraryLayout';
import type { Attempt, ReviewCard } from '../core/models';

import {
  readStoredSession,
  restoreStoredSession,
  saveStoredSession,
  clearStoredSession,
  sessionStorageScope
} from '../storage/sessionStorage';
import { defaultStudySettings, runtimeSettings } from '../core/studySettings';
import { readStudyPreferences, sanitizeStudyPreferences, writeStudyPreferences } from '../storage/studyPreferences';
import { button, clear, el, toast } from '../ui/dom';
import { appendIconLabel, createUiIcon, iconNameForModule } from '../ui/icons';
import type { SessionNextSteps } from '../ui/inlineQuizView';
import { moduleMeta } from '../ui/modulePresentation';
import { renderInlineQuiz, disposeInlineQuizzes } from './inlineQuiz';
import { renderFlashcardSession, disposeFlashcardSessions } from './flashcardSession';
import { AUTO_RESUME_KEY } from '../storage/libraryState';

type ToggleSettingKey = 'shuffle' | 'autoNext' | 'autoRevealAfterIdle' | 'showExample' | 'showNumber' | 'showCategory' | 'askConfidence';

/** The home resume banner asks for one automatic resume of this module. */
function takeAutoResume(moduleId: string): boolean {
  try {
    if (sessionStorage.getItem(AUTO_RESUME_KEY) !== moduleId) return false;
    sessionStorage.removeItem(AUTO_RESUME_KEY);
    return true;
  } catch {
    return false;
  }
}

function makeSelect(labelText: string, className = 'study-select'): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = el('label', 'field-label');
  const label = el('span', '', labelText);
  const select = el('select', className);
  wrap.append(label, select);
  return { wrap, select };
}

function lastStudiedLabel(time: string | undefined, now: Date): string {
  if (!time) return '未学習';
  const at = Date.parse(time);
  if (!Number.isFinite(at)) return '—';
  if (at >= startOfLocalCalendarDay(now)) {
    const saved = new Date(at);
    return `今日 ${saved.getHours()}:${String(saved.getMinutes()).padStart(2, '0')}`;
  }
  const days = Math.ceil((startOfLocalCalendarDay(now) - at) / 86_400_000);
  return days <= 1 ? '昨日' : `${days}日前`;
}

function coverStat(label: string, value: string): HTMLElement {
  const stat = el('div', 'module-cover-stat');
  stat.append(el('span', '', label), el('strong', '', value));
  return stat;
}

/** Four numbers on the wide cover: mastery, accuracy, due today and the last session. */
function fillCoverStats(target: HTMLElement, module: ModuleInfo, attempts: Attempt[], cards: ReviewCard[], now: Date): void {
  const own = attempts.filter((attempt) => attempt.moduleId === module.id);
  const graded = own.filter((attempt) => attempt.result !== 'revealed');
  const accuracy = graded.length ? `${Math.round((graded.filter((attempt) => attempt.result === 'correct').length / graded.length) * 100)}%` : '—';
  const ownCards = cards.filter((card) => card.moduleId === module.id);
  const end = endOfLocalCalendarDay(now);
  const due = new Set(
    ownCards
      .filter((card) => !card.suspended && card.state !== 'suspended' && card.dueAt && Date.parse(card.dueAt) <= end)
      .map((card) => card.questionId)
  ).size;
  const mastery = Math.round(moduleMastery(module, indexCardsByQuestion(ownCards)).ratio * 100);
  const last = own.reduce<string | undefined>((latest, attempt) => (!latest || attempt.answeredAt > latest ? attempt.answeredAt : latest), undefined);
  target.replaceChildren(
    coverStat('習熟', `${mastery}%`),
    coverStat('正答率', accuracy),
    coverStat('復習待ち', `${due}`),
    coverStat('最終学習', lastStudiedLabel(last, now))
  );
}

export async function renderModuleScreen(context: ScreenContext & { moduleId: string }): Promise<void> {
  const { store: studyStore, root, catalog: packView, resolveImage, isCurrent, moduleId } = context;
  const { home: navigateHome, review: navigateReview } = context.navigation;

  if (!isCurrent()) return;
  const foundModule = getModuleById(packView, moduleId);
  if (!foundModule) {
    clear(root);
    root.append(el('p', 'empty', '教材が見つかりません。'));
    return;
  }
  const module: ModuleInfo = foundModule;

  const questions = getQuestionsForModule(packView, module);
  const modulePackId = packView.modulePackIdById.get(module.id);
  const sessionQuestionPool = modulePackId
    ? packView.questions.filter((question) => packView.questionPackIdById.get(question.id) === modulePackId)
    : questions;
  const questionsById = new Map(questions.map((question) => [question.id, question]));
  const attempts = await studyStore.getAttempts();
  const bookmarks = await studyStore.getBookmarks();
  const revisions = await studyStore.getImportedPackRevisions();
  const sources = buildQuizAnswerSources(
    packView.questions,
    packView.modulePackIdById,
    await studyStore.getImportedPackAssets(),
    revisions
  );
  const storageScope = await sessionStorageScope(modulePackId ?? '', module, sessionQuestionPool);
  storageScope.packRevision = revisions.get(modulePackId ?? '') ?? 'builtin';
  storageScope.resetEpoch = revisions.get('') ?? '0';
  if (!isCurrent()) return;
  const wrongIds = getUnresolvedMistakeIds(attempts);
  const bookmarkIds = new Set(bookmarks);
  const wrongQuestions = questions.filter((question) => wrongIds.has(question.id));
  const bookmarkedQuestions = questions.filter((question) => bookmarkIds.has(question.id));
  const categories = listQuestionCategories(questions);
  const rangeOptions = buildRangeOptions(questions);
  const questionModes = getModuleStudyQuestionModes(questions);
  const storedSession = readStoredSession(module.id, questionsById, storageScope);
  const defaults = defaultStudySettings(module);
  const storedPreferences = modulePackId
    ? readStudyPreferences(modulePackId, module.id, undefined, storageScope.contentIdentity)
    : undefined;
  const settings = sanitizeStudyPreferences(defaults, storedPreferences, {
    validRanges: rangeOptions.map((option) => option.value),
    categories,
    questionModes
  });
  const persistStudyPreferences = () => {
    if (modulePackId && !writeStudyPreferences(modulePackId, module.id, settings, undefined, storageScope.contentIdentity))
      toast('学習設定を保存できませんでした。');
  };
  const persistSession = (session: QuizSession) => {
    if (!saveStoredSession(module.id, session, storageScope)) toast('再開位置を保存できませんでした。');
  };
  const clearSession = () => {
    if (!clearStoredSession(module.id, storageScope)) toast('再開位置を削除できませんでした。');
  };

  clear(root);
  const screen = el('main', 'screen module-screen');
  const header = el('header', 'topbar module-topbar');
  const back = button('', 'btn ghost');
  appendIconLabel(back, 'arrowLeft', 'ホーム');
  back.onclick = navigateHome;
  const review = button('', 'btn ghost');
  appendIconLabel(review, 'review', '復習');
  review.onclick = navigateReview;
  header.append(back, review);

  const info = el('section', 'hero-card module-cover');
  if (module.title.length > 24) info.classList.add('long-title');
  if (module.title.length > 42) info.classList.add('very-long-title');
  const meta = moduleMeta(module);
  info.style.setProperty('--module-accent', meta.accent);
  const coverIcon = el('div', 'module-cover-icon');
  coverIcon.append(createUiIcon(iconNameForModule(module), 'module-cover-svg'));
  info.append(
    coverIcon,
    el('p', 'eyebrow', module.subject),
    el('h1', '', module.title),
    el('p', '', module.description ?? 'インライン学習でテンポよく進めます。')
  );
  const tagNames = (module.tags ?? []).filter((tag) => tag !== module.subject && tag !== module.title).slice(0, 3);
  const stats = el('div', 'stats-row');
  stats.append(el('span', '', `${questions.length}問`), ...tagNames.map((tag) => el('span', 'tag', tag)));
  info.append(stats);
  const coverStats = el('div', 'module-cover-stats');
  coverStats.setAttribute('aria-label', 'この教材の成績');
  info.append(coverStats);

  // 学習条件: the pickers stay in view as one grouped list; the switches fold under 進め方と表示.
  const settingsCard = el('section', 'v2-conditions');
  settingsCard.setAttribute('aria-label', '学習条件');
  const settingsGrid = el('div', 'v2-condition-list');

  const countField = makeSelect('問題数');
  for (const [value, label] of [
    ['10', '10問'],
    ['20', '20問'],
    ['50', '50問'],
    ['all', '全部']
  ] as const) {
    const option = el('option', '', label);
    option.value = value;
    countField.select.append(option);
  }
  countField.select.value = String(settings.questionLimit);
  countField.select.onchange = () => {
    settings.questionLimit = countField.select.value === 'all' ? 'all' : Number(countField.select.value);
    persistStudyPreferences();
  };

  const rangeField = makeSelect('範囲');
  for (const optionInfo of rangeOptions) {
    const option = el('option', '', optionInfo.label);
    option.value = optionInfo.value;
    rangeField.select.append(option);
  }
  const wrongOption = el('option', '', `間違いだけ (${wrongQuestions.length}問)`) as HTMLOptionElement;
  wrongOption.value = 'wrong';
  rangeField.select.append(wrongOption);
  const bookmarkOption = el('option', '', `ブックマーク (${bookmarkedQuestions.length}問)`) as HTMLOptionElement;
  bookmarkOption.value = 'bookmarked';
  rangeField.select.append(bookmarkOption);
  rangeField.select.value = settings.selectedRange ?? 'all';
  rangeField.select.onchange = () => {
    settings.selectedRange = rangeField.select.value;
    persistStudyPreferences();
  };

  const categoryField = makeSelect('カテゴリ');
  const allCategory = el('option', '', '全部');
  allCategory.value = 'all';
  categoryField.select.append(allCategory);
  for (const category of categories) {
    const option = el('option', '', category);
    option.value = encodeStudyCategory(category);
    categoryField.select.append(option);
  }
  categoryField.select.value = settings.selectedCategory ?? 'all';
  categoryField.select.disabled = categories.length === 0;
  categoryField.select.onchange = () => {
    settings.selectedCategory = categoryField.select.value;
    persistStudyPreferences();
  };

  const answerField = makeSelect('回答形式');
  for (const [value, label] of [
    ['auto', '自動'],
    ['choice', '4択'],
    ['input', '入力'],
    ['flashcard', 'カード']
  ] as const) {
    const option = el('option', '', label);
    option.value = value;
    answerField.select.append(option);
  }
  answerField.select.value = settings.answerFormat ?? 'auto';
  answerField.select.onchange = () => {
    settings.answerFormat = answerField.select.value as StudySettings['answerFormat'];
    updateFlashcardToggles();
    persistStudyPreferences();
  };

  const questionModeField = makeSelect('出題形式');
  const sampleQuestion = questions.find((question) => question.sides) ?? questions.find(canAutoReverseQuestion) ?? questions[0];
  for (const mode of questionModes) {
    const option = el('option', '', getStudyQuestionModeLabel(mode, sampleQuestion)) as HTMLOptionElement;
    option.value = mode;
    questionModeField.select.append(option);
  }
  questionModeField.select.value = settings.questionMode ?? 'as_stored';
  questionModeField.select.disabled = questionModes.length <= 1;
  questionModeField.select.onchange = () => {
    settings.questionMode = questionModeField.select.value as StudySettings['questionMode'];
    persistStudyPreferences();
  };

  categoryField.wrap.hidden = categories.length === 0;
  questionModeField.wrap.hidden = questionModes.length <= 1;
  // 問題数 is chosen only with the segmented buttons above, so its select stays out of the list.
  settingsGrid.append(rangeField.wrap, categoryField.wrap, answerField.wrap, questionModeField.wrap);
  settingsCard.append(el('p', 'v2-group-title', '出題'), settingsGrid);

  const toggleGroups: Array<[string, Array<[ToggleSettingKey, string]>]> = [
    [
      '進め方',
      [
        ['shuffle', 'シャッフル'],
        ['autoNext', '正解時に自動で次へ'],
        ['autoRevealAfterIdle', '10秒無操作で答えを表示'],
        ['askConfidence', '回答前に自信を選ぶ']
      ]
    ],
    [
      '表示',
      [
        ['showExample', '例文表示'],
        ['showNumber', '番号表示'],
        ['showCategory', 'カテゴリ表示']
      ]
    ]
  ];
  const toggleBody = el('div', 'v2-toggle-groups');
  const toggleState = el('span', 'v2-customize-state');
  const toggleInputs: Array<[HTMLInputElement, string]> = [];
  const updateToggleState = () => {
    const on = toggleInputs.filter(([input]) => input.checked && !input.disabled).map(([, label]) => label);
    toggleState.textContent = on.length ? on.join('・') : 'すべてオフ';
  };
  const autoToggles: HTMLInputElement[] = [];
  for (const [title, toggles] of toggleGroups) {
    const group = el('div', 'v2-toggle-group');
    const settingRow = el('div', 'setting-row');
    for (const [key, label] of toggles) {
      const wrap = el('label', 'check-label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('role', 'switch');
      input.checked = Boolean(settings[key]);
      if (key === 'autoNext' || key === 'autoRevealAfterIdle' || key === 'askConfidence') autoToggles.push(input);
      input.onchange = () => {
        settings[key] = input.checked;
        persistStudyPreferences();
        updateToggleState();
      };
      toggleInputs.push([input, label]);
      wrap.append(input, document.createTextNode(` ${label}`));
      settingRow.append(wrap);
    }
    group.append(el('p', 'v2-group-title', title), settingRow);
    toggleBody.append(group);
  }
  const flashcardNotice = el(
    'p',
    'flashcard-toggle-notice',
    'カード：タップで表裏を切り替え、左へスワイプで「知らない」、右へスワイプで「知ってる」。カードの向きは「出題形式」を使います。自動で次へ・無操作で答えを表示・回答前の自信の選択は適用されません。'
  );
  function updateFlashcardToggles(): void {
    const flashcard = settings.answerFormat === 'flashcard';
    for (const input of autoToggles) input.disabled = flashcard;
    flashcardNotice.hidden = !flashcard;
    updateToggleState();
  }
  updateFlashcardToggles();
  toggleBody.prepend(flashcardNotice);

  const actions = el('div', 'module-secondary-actions');
  const start = button('', 'v2-start');
  appendIconLabel(start, 'arrowRight', '学習を始める', 'end');
  const quizMount = el('div', 'quiz-mount');

  function rerender(): void {
    void renderModuleScreen(context);
  }

  function mountSession(session: QuizSession): void {
    disposeInlineQuizzes(quizMount);
    disposeFlashcardSessions(quizMount);
    session.sourceByQuestionId ??= sources;
    persistSession(session);
    const update = (next: QuizSession) => {
      mountSession(next);
    };
    const renderSession = session.settings.answerFormat === 'flashcard' ? renderFlashcardSession : renderInlineQuiz;
    renderSession(
      quizMount,
      session,
      {
        onSessionChange: update,
        onSessionCheckpoint: persistSession,
        onComplete: () => {
          clearSession();
          rerender();
        },
        onExit: () => {
          // Disposing writes the last checkpoint, so the cover shows a resume button.
          disposeInlineQuizzes(quizMount);
          disposeFlashcardSessions(quizMount);
          rerender();
        },
        nextSteps
      },
      { store: studyStore, isCurrent, resolveImageAsset: resolveImage }
    );
  }

  function startSession(baseSettings: StudySettings, mode: 'normal' | 'review'): void {
    const selected = selectSessionQuestions(questions, baseSettings, { wrongQuestionIds: wrongIds, bookmarkedQuestionIds: bookmarkIds });
    if (!selected.length) {
      toast('出題できる問題がありません。');
      return;
    }
    const session = createSession(module, selected, runtimeSettings(baseSettings), mode, sessionQuestionPool);
    mountSession(session);
  }

  start.onclick = () => startSession(settings, 'normal');

  async function tomorrowPreview(): Promise<string | undefined> {
    const activeIds = new Set(packView.questions.map((question) => question.id));
    const cards = (await studyStore.getReviewCards()).filter((card) => activeIds.has(card.questionId));
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(12, 0, 0, 0);
    const due = summarizeReviewSchedule(cards, tomorrow).dueToday;
    return due > 0 ? `明日の復習予定：${due}問（すべての教材）` : '明日の復習予定はまだありません。';
  }

  function nextSteps(done: QuizSession): SessionNextSteps {
    const missed = missedSessionQuestions(done);
    const seen = new Set(done.queue.map((question) => question.id));
    // Filter the whole module first so numbered ranges keep their original ordinals.
    const eligible = filterStudyQuestions(questions, settings, { wrongQuestionIds: wrongIds, bookmarkedQuestionIds: bookmarkIds }).filter(
      (question) => !seen.has(question.id)
    );
    const rest =
      done.mode === 'normal'
        ? selectSessionQuestions(eligible, { ...settings, selectedRange: 'all', selectedCategory: 'all', filter: 'all' })
        : [];
    const actions: SessionNextSteps['actions'] = [];
    if (missed.length) {
      actions.push({
        id: 'retry-mistakes',
        label: `間違えた${missed.length}問だけもう一周`,
        detail: '答えを見た問題も入ります',
        primary: true,
        run: () => mountSession({ ...restartSession(done, missed), mode: 'review' })
      });
    }
    if (rest.length) {
      actions.push({
        id: 'continue',
        label: `続きの${rest.length}問`,
        detail: '同じ条件で、今回出なかった問題',
        primary: !missed.length,
        run: () => mountSession(createSession(module, rest, runtimeSettings(settings), 'normal', sessionQuestionPool))
      });
    }
    actions.push({
      id: 'finish',
      label: '今日はここまで',
      detail: '教材の画面に戻ります',
      run: () => {
        clearSession();
        rerender();
      }
    });
    return { actions, preview: tomorrowPreview() };
  }

  let resume: HTMLButtonElement | undefined;
  if (storedSession) {
    const resumeLabel =
      storedSession.index >= storedSession.questions.length
        ? '結果を再開'
        : `再開 (${storedSession.index + 1}/${storedSession.questions.length})`;
    resume = button(resumeLabel, 'v2-resume');
    resume.onclick = () => {
      const session = restoreStoredSession(module, storedSession, questionsById, sessionQuestionPool);
      if (!session) {
        clearSession();
        toast('保存された学習状態を復元できませんでした。');
        return;
      }
      mountSession(session);
    };
    if (takeAutoResume(module.id)) resume.click();
  }

  if (wrongQuestions.length) {
    const mistakes = button(`間違いだけ ${wrongQuestions.length}問`, 'btn');
    mistakes.onclick = () => startSession({ ...settings, selectedRange: 'all', filter: 'wrong' }, 'review');
    actions.append(mistakes);
  }

  if (bookmarkedQuestions.length) {
    const bookmark = button(`ブックマーク ${bookmarkedQuestions.length}問`, 'btn');
    bookmark.onclick = () => startSession({ ...settings, selectedRange: 'all', filter: 'bookmarked' }, 'review');
    actions.append(bookmark);
  }

  const quick = el('section', 'v2-quick-start');
  const quickLabel = el('div', 'v2-quick-label');
  quickLabel.append(el('strong', '', resume ? '続きから' : '問題数'));
  const lengths = el('div', 'v2-lengths');
  lengths.setAttribute('role', 'group');
  lengths.setAttribute('aria-label', '問題数');
  const quickValues: Array<[string, string]> = [
    ['10', '10問'],
    ['20', '20問'],
    ['50', '50問'],
    ['all', '全部']
  ];
  const quickButtons: HTMLButtonElement[] = [];
  const updateQuickSelection = () => {
    for (const item of quickButtons) item.classList.toggle('active', item.dataset.value === countField.select.value);
  };
  for (const [value, label] of quickValues) {
    const quickButton = button(label, 'v2-length');
    quickButton.dataset.value = value;
    quickButton.onclick = () => {
      countField.select.value = value;
      countField.select.dispatchEvent(new Event('change', { bubbles: true }));
      updateQuickSelection();
    };
    quickButtons.push(quickButton);
    lengths.append(quickButton);
  }
  countField.select.addEventListener('change', updateQuickSelection);
  updateQuickSelection();
  if (resume) {
    start.classList.add('is-secondary');
    start.replaceChildren();
    appendIconLabel(start, 'arrowRight', '最初から始める', 'end');
    quick.append(quickLabel, resume, el('p', 'v2-lengths-label', '問題数'), lengths);
  } else {
    quick.append(quickLabel, lengths);
  }
  if (actions.childElementCount) quick.append(actions);

  // 進め方と表示 rises as a bottom sheet, so opening it never makes the page longer.
  const customize = button('', 'v2-customize');
  customize.setAttribute('aria-haspopup', 'dialog');
  const customizeTitle = el('span', 'v2-customize-title');
  customizeTitle.append(createUiIcon('sliders', 'v2-customize-icon'), document.createTextNode('進め方と表示'));
  customize.append(customizeTitle, toggleState);
  const sheet = el('dialog', 'bottom-sheet v2-settings-sheet');
  sheet.setAttribute('aria-label', '進め方と表示');
  const sheetHead = el('div', 'v2-settings-sheet-head');
  const sheetDone = button('完了', 'v2-settings-sheet-done');
  sheetHead.append(el('h2', '', '進め方と表示'), sheetDone);
  const sheetStart = button('この条件で始める', 'btn primary v2-settings-sheet-start');
  const sheetBody = el('div', 'bottom-sheet-body');
  sheetBody.append(sheetHead, toggleBody, sheetStart);
  sheet.append(el('div', 'bottom-sheet-grab'), sheetBody);
  const closeSheet = () => {
    window.removeEventListener('hashchange', closeSheet);
    if (sheet.open) {
      if (typeof sheet.close === 'function') sheet.close();
      else sheet.removeAttribute('open');
    }
  };
  customize.onclick = () => {
    if (sheet.open) return;
    if (typeof sheet.showModal === 'function') sheet.showModal();
    else sheet.setAttribute('open', '');
    window.addEventListener('hashchange', closeSheet);
  };
  sheetDone.onclick = closeSheet;
  // A click on the dialog itself landed on the backdrop, outside the sheet.
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet) closeSheet();
  });
  sheet.addEventListener('close', () => {
    window.removeEventListener('hashchange', closeSheet);
    if (customize.isConnected) customize.focus();
  });
  sheetStart.onclick = () => {
    closeSheet();
    start.click();
  };
  settingsCard.append(customize, sheet);

  // The start button stays at the bottom edge with what it will start, however far the conditions scroll.
  const dock = el('div', 'v2-start-dock');
  const dockSummary = el('p', 'v2-start-summary');
  dockSummary.setAttribute('aria-live', 'polite');
  const optionText = (select: HTMLSelectElement) => select.selectedOptions[0]?.textContent?.replace(/\s*[（(].*$/, '') ?? '';
  const updateDockSummary = () => {
    const count = selectSessionQuestions(questions, settings, { wrongQuestionIds: wrongIds, bookmarkedQuestionIds: bookmarkIds }).length;
    const parts = [`${count}問`, optionText(rangeField.select)];
    if (!categoryField.wrap.hidden && categoryField.select.value !== 'all') parts.push(optionText(categoryField.select));
    parts.push(optionText(answerField.select));
    dockSummary.textContent = parts.join(' ・ ');
  };
  settingsCard.addEventListener('change', updateDockSummary);
  countField.select.addEventListener('change', updateDockSummary);
  updateDockSummary();
  dock.append(dockSummary, start);

  // Wide layouts have room for every switch, so 進め方と表示 sits open beside the pickers instead of in a sheet.
  const inlineToggles = el('section', 'v2-settings-inline');
  inlineToggles.setAttribute('aria-label', '進め方と表示');
  const wideLayout = typeof matchMedia === 'function' ? matchMedia(WIDE_LAYOUT_QUERY) : undefined;
  const placeToggles = () => {
    if (wideLayout?.matches) {
      closeSheet();
      if (toggleBody.parentElement !== inlineToggles) inlineToggles.append(toggleBody);
    } else if (toggleBody.parentElement !== sheetBody) {
      sheetBody.insertBefore(toggleBody, sheetStart);
    }
  };
  placeToggles();
  const onLayoutChange = () => {
    if (!screen.isConnected) {
      wideLayout?.removeEventListener('change', onLayoutChange);
      return;
    }
    placeToggles();
  };
  wideLayout?.addEventListener('change', onLayoutChange);

  // Phones read these wrappers as plain flow (display: contents); wide layouts make them two columns.
  const startPanel = el('div', 'module-start-panel');
  startPanel.append(quick, dock);
  const conditionsColumn = el('div', 'module-conditions-column');
  conditionsColumn.append(settingsCard, inlineToggles);
  screen.append(header, info, startPanel, conditionsColumn, renderDeckList(), quizMount);
  root.append(screen);

  void Promise.resolve()
    .then(() => studyStore.getReviewCards())
    .then((cards) => {
      if (!isCurrent()) return;
      fillCoverStats(coverStats, module, attempts, cards, new Date());
      fillDeckMastery(cards);
    })
    .catch(() => {
      // The numbers are a summary; the screen works without them.
    });

  /** The decks of this module's folder, for the wide sidebar (PC) or list pane (iPad landscape). */
  function renderDeckList(): HTMLElement {
    const visible = getActiveModules(packView).filter((item) => item.questionIds.length > 0);
    const byId = new Map(visible.map((item) => [item.id, item]));
    const folders = buildHomeFolders(packView.packs, visible, readLibraryLayout());
    const folder = folders.find((item) => item.moduleIds.includes(module.id));
    const pane = el('section', 'module-deck-list');
    pane.dataset.navSlot = 'module-decks';
    pane.setAttribute('aria-label', folder ? `${folder.title}の教材` : '教材');
    const today = button('今日のループを始める', 'module-deck-today');
    today.onclick = context.navigation.today;
    pane.append(today, el('p', 'module-deck-folder', folder?.title ?? '教材'));
    const list = el('div', 'module-deck-items');
    for (const id of folder?.moduleIds ?? [module.id]) {
      const item = byId.get(id);
      if (!item) continue;
      const current = item.id === module.id;
      const link = button('', current ? 'module-deck-item is-current' : 'module-deck-item');
      link.dataset.moduleId = item.id;
      link.style.setProperty('--deck-accent', moduleMeta(item).accent);
      if (current) link.setAttribute('aria-current', 'page');
      const mark = el('span', 'module-deck-mark');
      mark.append(createUiIcon(iconNameForModule(item), 'module-deck-svg'));
      const text = el('span', 'module-deck-text');
      text.append(el('strong', '', item.title), el('small', 'module-deck-meta', `${item.questionIds.length}問`));
      link.append(mark, text);
      link.onclick = () => {
        if (!current) context.navigation.module(item.id);
      };
      list.append(link);
    }
    pane.append(list);
    return pane;
  }

  function fillDeckMastery(cards: ReviewCard[]): void {
    const byQuestion = indexCardsByQuestion(cards);
    const visible = new Map(getActiveModules(packView).map((item) => [item.id, item]));
    for (const link of root.querySelectorAll<HTMLElement>('.module-deck-item[data-module-id]')) {
      const item = visible.get(link.dataset.moduleId ?? '');
      const meta = link.querySelector('.module-deck-meta');
      if (!item || !meta) continue;
      meta.textContent = `${item.questionIds.length}問 ・ 習熟 ${Math.round(moduleMastery(item, byQuestion).ratio * 100)}%`;
    }
  }
}
