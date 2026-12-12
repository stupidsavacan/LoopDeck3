import { getCorrectAnswer, judgeInputAnswer, normalizeAnswer } from '../core/answerJudge';
import type { Attempt, Question } from '../core/models';
import { getPresentedStudyPair, type StudyPair } from '../core/questionPresentation';
import { AGAIN_DELAY_MINUTES, correctRatingIntervals, type CorrectRating } from '../core/scheduler';
import { buildSentenceDiff } from '../core/sentenceDiff';
import { elapsedForSession, type QuizSession } from '../core/sessionEngine';
import type { WrongAnswerExplanation } from '../core/wrongAnswerExplanation';
import { isSafeImageAssetRef, isSafeImageDataUrl } from '../packs/assetSafety';
import type { QuestionImageAssetResolver } from '../packs/packAssetResolver';
import type { SavedReview } from '../storage/storageTypes';
import { button, el } from '../ui/dom';

const IMAGE_MISSING_MESSAGE = '画像参照は保持されていますが、画像ファイルが見つかりません。';
const IMAGE_UNSAFE_MESSAGE = '画像参照は保持されています。表示は未実装または安全でない参照のためスキップしました。';
const IMAGE_LOAD_ERROR_MESSAGE = '画像参照は保持されています。画像ファイルはまだ表示できません。';

function answerToText(answer: string | string[]): string {
  return Array.isArray(answer) ? answer.join(' / ') : answer;
}

function wrongAnswerLabel(source: WrongAnswerExplanation['source']): string {
  return source === 'choice'
    ? '\u9078\u3093\u3060\u7b54\u3048\u306b\u3064\u3044\u3066'
    : '\u5165\u529b\u3057\u305f\u7b54\u3048\u306b\u3064\u3044\u3066';
}

function appendExplanation(container: HTMLElement, className: string, label: string, text: string): void {
  const node = el('p', `explanation ${className}`);
  node.append(el('strong', '', `${label}\uff1a`), document.createTextNode(text));
  container.append(node);
}

function pairText(explanation: WrongAnswerExplanation): string | undefined {
  if (!explanation.pair) return undefined;
  const { front, back } = explanation.pair;
  const alias =
    explanation.matchRole === 'acceptable_answer' ||
    explanation.matchRole === 'accepted_answer' ||
    explanation.matchRole === 'front_alias' ||
    explanation.matchRole === 'back_alias';
  const multipleRoles = explanation.matchKind === 'lookup' && (explanation.alternatives?.length ?? 0) > 1;
  const aliasNote = alias
    ? ` / \u300c${explanation.value}\u300d\u306f\u767b\u9332\u6e08\u307f\u306e\u5225\u89e3\u30fb\u8868\u73fe\u306e1\u3064\u3067\u3059\u3002`
    : '';
  const roleNote = multipleRoles
    ? ` / \u300c${explanation.value}\u300d\u306f\u540c\u3058\u554f\u984c\u5185\u306e\u8907\u6570\u306e\u767b\u9332\u6b04\u306b\u4e00\u81f4\u3057\u307e\u3059\u3002`
    : '';
  return `${front.label}: ${front.text} / ${back.label}: ${back.text}${aliasNote}${roleNote}`;
}

function matchedSideOf(explanation: WrongAnswerExplanation): 'front' | 'back' {
  return explanation.matchRole === 'front' || explanation.matchRole === 'front_alias' ? 'front' : 'back';
}

/** The table shows the details, so one plain sentence says where the answer came from. */
function confusionNote(explanation: WrongAnswerExplanation, pair: StudyPair): string {
  const alias =
    explanation.matchRole === 'acceptable_answer' ||
    explanation.matchRole === 'accepted_answer' ||
    explanation.matchRole === 'front_alias' ||
    explanation.matchRole === 'back_alias';
  const label = pair[matchedSideOf(explanation)].label;
  return `「${explanation.value}」は、右の問題の「${label}」${alias ? 'の別の言い方' : ''}です。`;
}

function confusionCell(heading: string, pair: StudyPair, matchedSide?: 'front' | 'back'): HTMLElement {
  const cell = el('div', 'confusion-column');
  cell.append(el('span', 'confusion-heading', heading));
  for (const side of ['front', 'back'] as const) {
    const row = el('div', side === matchedSide ? 'confusion-side is-match' : 'confusion-side');
    row.append(el('span', 'confusion-label', pair[side].label), el('strong', 'confusion-text', pair[side].text));
    cell.append(row);
  }
  return cell;
}

/** Side-by-side view of the current question and the question the learner's answer belongs to. */
export function renderConfusionTable(current: Question, explanation: WrongAnswerExplanation): HTMLElement | undefined {
  if ((explanation.matchKind !== 'lookup' && explanation.matchKind !== 'exact_origin') || !explanation.pair) return undefined;
  const matchedSide = matchedSideOf(explanation);
  const table = el('div', 'confusion-table');
  table.setAttribute('role', 'group');
  table.setAttribute('aria-label', '問題の比較');
  table.append(
    confusionCell('この問題', getPresentedStudyPair(current)),
    confusionCell(`「${explanation.value}」が答えの問題`, explanation.pair, matchedSide)
  );
  return table;
}

/** The marks on the options already say the pick was wrong; a panel only earns its place by saying more. */
function hasWrongAnswerInsight(explanation: WrongAnswerExplanation): boolean {
  return explanation.found && explanation.matchKind !== 'not_found';
}

function appendWrongAnswerExplanation(
  container: HTMLElement,
  question: Question,
  explanation: WrongAnswerExplanation | undefined,
  onDetour?: (explanation: WrongAnswerExplanation) => void
): void {
  if (!explanation || !hasWrongAnswerInsight(explanation)) return;
  const label = wrongAnswerLabel(explanation.source);

  const table = renderConfusionTable(question, explanation);
  if (table && explanation.pair) {
    const block = el('div', 'explanation wrong-answer-explanation');
    const intro = el('p');
    intro.append(el('strong', '', `${label}：`), document.createTextNode(confusionNote(explanation, explanation.pair)));
    block.append(intro, table);
    if (onDetour) {
      const detour = el('button', 'btn rival-open', '寄り道して見分ける');
      detour.type = 'button';
      detour.onclick = () => onDetour(explanation);
      block.append(detour);
    }
    container.append(block);
    return;
  }

  if (explanation.matchKind === 'ambiguous') {
    const alternatives = explanation.alternatives ?? [];
    const summaries = alternatives.map((alternative) => {
      if (!alternative.pair) return alternative.matchedAnswer;
      return `${alternative.pair.front.label}: ${alternative.pair.front.text} / ${alternative.pair.back.label}: ${alternative.pair.back.text}`;
    });
    appendExplanation(
      container,
      'wrong-answer-explanation',
      label,
      `\u300c${explanation.value}\u300d\u306f\u8907\u6570\u306e\u554f\u984c\u30fb\u767b\u9332\u8868\u73fe\u306b\u4e00\u81f4\u3057\u307e\u3059\u3002 ${summaries.join(' / ')}`
    );
    return;
  }

  const matched = explanation.matchedAnswer ?? explanation.value;
  appendExplanation(container, 'wrong-answer-explanation', label, pairText(explanation) ?? matched);
}

/**
 * A missed English sentence is shown as the model sentence with the learner's words folded in:
 * words only in the model are marked, words only in the learner's sentence are struck through.
 * It compares with a memorized model sentence, so it never says the learner's English is wrong.
 */
function renderSentenceDiff(question: Question, typed: string): HTMLElement | undefined {
  if (question.type === 'multi_select') return undefined;
  const diff = buildSentenceDiff(question, typed);
  if (!diff) return undefined;
  const box = el('div', 'sentence-diff');
  const line = el('p', 'sentence-diff-line');
  line.lang = 'en';
  // Neighbouring words of one kind share a mark, so "my cousin" reads as one phrase.
  const runs: Array<{ kind: (typeof diff.parts)[number]['kind']; words: string[] }> = [];
  for (const part of diff.parts) {
    const last = runs[runs.length - 1];
    if (last?.kind === part.kind) last.words.push(part.text);
    else runs.push({ kind: part.kind, words: [part.text] });
  }
  runs.forEach((run, index) => {
    if (index > 0) line.append(document.createTextNode(' '));
    const text = run.words.join(' ');
    if (run.kind === 'same') {
      line.append(document.createTextNode(text));
      return;
    }
    const mark = el(run.kind === 'missing' ? 'ins' : 'del');
    mark.append(el('span', 'visually-hidden', run.kind === 'missing' ? '模範解答にある語：' : 'あなたの答えにある語：'), text);
    line.append(mark);
  });
  if (diff.ending) line.append(document.createTextNode(diff.ending));
  box.append(el('span', 'sentence-diff-label', '模範解答との違い'), line);
  return box;
}

export function appendQuizResult(
  container: HTMLElement,
  question: Question,
  result: Attempt['result'],
  nearMiss = false,
  wrongExplanation?: WrongAnswerExplanation,
  onDetour?: (explanation: WrongAnswerExplanation) => void,
  typedAnswer?: string
): void {
  // The verdict and the right answer lead in one line; explanations follow in order of importance.
  const resultBox = el('div', result === 'correct' ? 'result correct' : 'result wrong');
  const answerText = answerToText(getCorrectAnswer(question));
  resultBox.append(
    el('strong', 'result-verdict', result === 'revealed' ? '答え表示' : result === 'correct' ? '正解' : '不正解'),
    el('span', 'result-answer', result === 'correct' ? `「${answerText}」` : `正解は「${answerText}」`)
  );
  const sentenceDiff = result === 'wrong' && typedAnswer !== undefined ? renderSentenceDiff(question, typedAnswer) : undefined;
  if (sentenceDiff) resultBox.append(sentenceDiff);
  if (nearMiss) resultBox.append(el('span', 'near-miss-note', 'かなり近い答えです。復習優先度は軽めに記録しました。'));
  container.append(resultBox);
  appendResultSections(container, resultPanels(question, result, wrongExplanation, onDetour));
}

const RATING_CHOICES: Array<[CorrectRating, string]> = [
  ['hard', 'あやふや'],
  ['good', 'ふつう'],
  ['easy', '楽勝']
];

export function describeInterval(days: number): string {
  if (days <= 0) return '今日中';
  if (days === 1) return '明日';
  if (days < 30) return `${days}日後`;
  return `約${Math.round(days / 30)}か月後`;
}

/**
 * Says when the card comes back. A correct answer is rated from its speed without asking,
 * and the learner can pick another feel in one tap when the speed told the wrong story.
 */
export function renderReviewSchedule(
  review: SavedReview,
  onRevise?: (rating: CorrectRating) => Promise<SavedReview | undefined>
): HTMLElement {
  const box = el('div', 'review-schedule');
  box.setAttribute('aria-live', 'polite');
  const line = el('p', 'review-schedule-line');
  const fill = (current: SavedReview) => {
    box.dataset.rating = current.log.rating;
    line.replaceChildren();
    if (current.log.rating === 'again') {
      const subject = current.log.result === 'revealed' ? '答えを見た問題' : '間違えた問題';
      line.append(document.createTextNode(`${subject}は、${AGAIN_DELAY_MINUTES}分後から復習に並びます`));
      return;
    }
    line.append(document.createTextNode('次の復習は '), el('strong', '', describeInterval(current.log.nextIntervalDays)));
  };
  fill(review);
  box.append(line);
  if (!onRevise || review.log.rating === 'again') return box;

  const intervals = correctRatingIntervals(review.log);
  const group = el('div', 'rating-choices');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', '手ごたえ（回答の速さから判定。違えば選び直せます）');
  group.append(el('span', 'rating-choices-label', '手ごたえ'));
  const options = RATING_CHOICES.map(([rating, label]) => {
    const option = button('', 'rating-choice');
    option.append(el('span', 'rating-choice-name', label), el('span', 'rating-choice-when', describeInterval(intervals[rating])));
    option.dataset.rating = rating;
    return option;
  });
  const sync = (current: SavedReview) => {
    for (const option of options) option.setAttribute('aria-pressed', String(option.dataset.rating === current.log.rating));
  };
  sync(review);
  for (const option of options) {
    option.onclick = async () => {
      const rating = option.dataset.rating as CorrectRating;
      if (option.getAttribute('aria-pressed') === 'true') return;
      for (const other of options) other.disabled = true;
      const revised = await onRevise(rating);
      for (const other of options) other.disabled = false;
      if (!revised) return;
      fill(revised);
      sync(revised);
    };
  }
  group.append(...options);
  box.append(group);
  return box;
}

interface ResultPanel {
  id: 'correct' | 'picked' | 'more';
  label: string;
  fill(panel: HTMLElement): void;
}

function resultPanels(
  question: Question,
  result: Attempt['result'],
  wrongExplanation?: WrongAnswerExplanation,
  onDetour?: (explanation: WrongAnswerExplanation) => void
): ResultPanel[] {
  const panels: ResultPanel[] = [];
  const correctText = question.explanation;
  if (correctText) {
    panels.push({
      id: 'correct',
      label: '解説',
      fill: (panel) => appendExplanation(panel, 'correct-answer-explanation', '解説', correctText)
    });
  }
  if (result !== 'wrong' || !wrongExplanation || !hasWrongAnswerInsight(wrongExplanation)) return panels;
  panels.push({
    id: 'picked',
    label: wrongExplanation.source === 'choice' ? '選んだ答え' : '入力した答え',
    fill: (panel) => appendWrongAnswerExplanation(panel, question, wrongExplanation, onDetour)
  });
  const supplement = wrongExplanation.found && wrongExplanation.matchKind !== 'ambiguous' ? wrongExplanation.explanation : undefined;
  if (supplement) {
    panels.push({
      id: 'more',
      label: '補足',
      fill: (panel) => appendExplanation(panel, 'wrong-answer-supplement', '補足', supplement)
    });
  }
  return panels;
}

/**
 * Explanations stack by importance instead of hiding behind tabs: why the right answer is right comes first,
 * the learner's own answer sits in a shaded box below (folded to a few lines when long), and 補足 opens on demand.
 */
function appendResultSections(container: HTMLElement, panels: ResultPanel[]): void {
  for (const panel of panels) {
    if (panel.id === 'more') {
      const more = el('details', 'result-section result-more');
      more.dataset.panel = panel.id;
      more.append(el('summary', '', panel.label));
      panel.fill(more);
      container.append(more);
      continue;
    }
    const section = el('div', `result-section result-section-${panel.id}`);
    section.dataset.panel = panel.id;
    panel.fill(section);
    if (panel.id === 'picked') foldLongSection(section);
    container.append(section);
  }
}

/** Long confusion notes start folded; the detour button stays outside the fold so it is always reachable. */
function foldLongSection(section: HTMLElement): void {
  const detour = section.querySelector<HTMLButtonElement>('.rival-open');
  const body = el('div', 'result-section-body');
  body.append(...section.childNodes);
  const toggle = el('button', 'result-section-toggle', '続きを読む');
  toggle.type = 'button';
  toggle.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  toggle.onclick = () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? '閉じる' : '続きを読む';
    section.classList.toggle('is-folded', !open);
  };
  section.append(body, toggle);
  if (detour) section.append(detour);
  section.classList.add('is-folded');
  window.requestAnimationFrame(() => {
    if (!section.isConnected) return;
    if (body.scrollHeight > body.clientHeight + 4) toggle.hidden = false;
    else section.classList.remove('is-folded');
  });
}

function isCorrectChoice(question: Question, choice: string): boolean {
  if (question.type === 'multi_select')
    return question.correctChoices.some((answer) => normalizeAnswer(answer) === normalizeAnswer(choice));
  return judgeInputAnswer(question, choice);
}

/** After answering, show which choice was right and which one the learner picked. */
export function markChoiceResults(
  buttons: ReadonlyMap<HTMLButtonElement, string>,
  question: Question,
  answer: string | string[],
  revealed: boolean
): void {
  const picked = new Set(revealed ? [] : Array.isArray(answer) ? answer : [answer]);
  for (const [choiceButton, choice] of buttons) {
    const correct = isCorrectChoice(question, choice);
    const chosen = picked.has(choice);
    if (!correct && !chosen) continue;
    choiceButton.classList.add(correct ? 'is-correct' : 'is-wrong-pick');
    if (chosen) choiceButton.classList.add('is-picked');
    choiceButton.append(el('span', 'choice-mark', correct ? (chosen ? '正解・あなたの答え' : '正解') : 'あなたの答え'));
  }
}

function fallback(message: string): HTMLElement {
  return el('p', 'image-fallback', message);
}

export function renderQuestionImage(question: Question, resolveImageAsset: QuestionImageAssetResolver): HTMLElement | undefined {
  if (!question.imageAsset) return undefined;
  if (!isSafeImageAssetRef(question.imageAsset)) return fallback(IMAGE_UNSAFE_MESSAGE);
  const mount = el('div', 'question-image-mount');
  mount.append(fallback('画像を読み込んでいます。'));
  void resolveImageAsset(question)
    .then((resolvedAsset) => {
      if (!resolvedAsset) {
        mount.replaceChildren(fallback(IMAGE_MISSING_MESSAGE));
        return;
      }
      if (!isSafeImageDataUrl(resolvedAsset) && !isSafeImageAssetRef(resolvedAsset)) {
        mount.replaceChildren(fallback(IMAGE_UNSAFE_MESSAGE));
        return;
      }
      const image = el('img', 'question-image');
      image.src = resolvedAsset;
      image.alt = '問題資料画像';
      image.loading = 'lazy';
      image.onerror = () => mount.replaceChildren(fallback(IMAGE_LOAD_ERROR_MESSAGE));
      mount.replaceChildren(image);
    })
    .catch(() => mount.replaceChildren(fallback(IMAGE_LOAD_ERROR_MESSAGE)));
  return mount;
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}分${String(seconds).padStart(2, '0')}秒` : `${seconds}秒`;
}

export function renderQuizMeta(session: QuizSession, question: Question): HTMLElement {
  const wrap = el('div', 'quiz-meta-wrap');
  const meta = el('div', 'quiz-meta');
  meta.append(el('span', '', `${session.index + 1} / ${session.queue.length}`));
  if (session.settings.showNumber && question.number) meta.append(el('span', '', `No.${question.number}`));
  if (session.settings.showCategory && question.category) meta.append(el('span', '', question.category));

  const progress = session.queue.length > 0 ? Math.min(100, ((session.index + 1) / session.queue.length) * 100) : 0;
  const progressNode = el('div', 'quiz-progress');
  progressNode.setAttribute('role', 'progressbar');
  progressNode.setAttribute('aria-label', '学習進捗');
  progressNode.setAttribute('aria-valuemin', '0');
  progressNode.setAttribute('aria-valuemax', '100');
  progressNode.setAttribute('aria-valuenow', String(Math.round(progress)));
  const fill = el('div', 'quiz-progress-fill');
  fill.style.width = `${progress}%`;
  progressNode.append(fill);

  wrap.append(meta, progressNode);
  return wrap;
}

type SummaryTone = 'correct' | 'wrong';

function summaryGrid(items: Array<[string, string, SummaryTone?]>, className = 'session-summary-grid'): HTMLElement {
  const grid = el('div', className);
  for (const [label, value, tone] of items) {
    const item = el('div', tone ? `summary-stat is-${tone}` : 'summary-stat');
    item.append(el('span', '', label), el('strong', '', value));
    grid.append(item);
  }
  return grid;
}

/** The headline of a finished session: how much of it was right, drawn like the home hero's ring. */
function sessionResult(answered: number, correct: number, accuracy: number): HTMLElement {
  const result = el('div', 'session-result');
  const ring = el('div', 'session-ring');
  ring.style.setProperty('--ratio', String(accuracy));
  ring.setAttribute('role', 'img');
  ring.setAttribute('aria-label', `正答率 ${accuracy}%`);
  const center = el('div', 'session-ring-center');
  center.append(el('strong', '', `${accuracy}%`), el('span', '', '正答率'));
  ring.append(center);
  const copy = el('div', 'session-result-copy');
  copy.append(el('p', 'session-result-headline', `${answered}問中 ${correct}問正解`));
  result.append(ring, copy);
  return result;
}

export function renderSessionSummary(session: QuizSession, now = Date.now()): HTMLElement {
  const attempts = session.attempts;
  const correct = attempts.filter((attempt) => attempt.result === 'correct').length;
  const wrong = attempts.filter((attempt) => attempt.result === 'wrong').length;
  const revealed = attempts.filter((attempt) => attempt.result === 'revealed').length;
  const nearMiss = attempts.filter((attempt) => attempt.nearMiss).length;
  const answered = attempts.length;
  const accuracy = answered > 0 ? Math.round((correct / answered) * 100) : 0;
  const elapsed = elapsedForSession(session, 0, now);
  const average = answered > 0 ? attempts.reduce((sum, attempt) => sum + attempt.elapsedMs, 0) / answered : 0;

  const summary = el('div', 'session-summary');
  if (answered > 0) summary.append(sessionResult(answered, correct, accuracy));
  summary.append(
    summaryGrid(
      [
        ['正解', `${correct}問`, 'correct'],
        ['ミス', `${wrong}問`, 'wrong'],
        ['所要時間', formatDuration(elapsed)]
      ],
      'session-summary-grid session-summary-main'
    )
  );
  const more = el('details', 'session-summary-more');
  more.append(
    el('summary', '', '詳しい記録'),
    summaryGrid([
      ['正答率', `${accuracy}%`],
      ['答え表示', `${revealed}問`],
      ['ニアミス', `${nearMiss}問`],
      ['学習問題数', `${session.queue.length}問`],
      ['回答記録', `${answered}件`],
      ['平均回答時間', answered > 0 ? `${Math.round(average / 100) / 10}秒 / 問` : '記録なし']
    ])
  );
  summary.append(more);
  return summary;
}

export interface SessionNextAction {
  id: 'retry-mistakes' | 'continue' | 'finish';
  label: string;
  detail?: string;
  primary?: boolean;
  run(): void;
}

export interface SessionNextSteps {
  actions: SessionNextAction[];
  /** One line about tomorrow's reviews; resolves after the summary is already on screen. */
  preview?: Promise<string | undefined>;
}

/** The end of a session offers what to do next instead of only a way back. */
export function renderNextActions(steps: SessionNextSteps): HTMLElement {
  const section = el('section', 'next-actions');
  section.setAttribute('aria-label', '次にやること');
  section.append(el('h4', 'next-actions-title', '次にやること'));
  const list = el('div', 'next-actions-list');
  for (const action of steps.actions) {
    const item = el('button', action.primary ? 'next-action primary' : 'next-action');
    item.type = 'button';
    item.dataset.action = action.id;
    item.append(el('strong', 'next-action-label', action.label));
    if (action.detail) item.append(el('span', 'next-action-detail', action.detail));
    item.onclick = () => action.run();
    list.append(item);
  }
  section.append(list);
  if (steps.preview) {
    const preview = el('p', 'next-preview');
    preview.hidden = true;
    section.append(preview);
    void steps.preview
      .then((text) => {
        if (!text) return;
        preview.textContent = text;
        preview.hidden = false;
      })
      .catch(() => undefined);
  }
  return section;
}
