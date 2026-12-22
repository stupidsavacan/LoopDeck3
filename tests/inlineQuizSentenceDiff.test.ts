// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import type { ModuleInfo, Question } from '../src/core/models';
import { createSession } from '../src/core/sessionEngine';
import { renderInlineQuiz } from '../src/screens/inlineQuiz';
import { studyStore } from '../src/storage/studyRepository';

const moduleInfo: ModuleInfo = {
  id: 'sentence-diff-module',
  folderId: 'f',
  title: '英文暗記',
  subject: '英語',
  questionIds: []
};

function inputQuestion(id: string, answer: string): Question {
  return { id, moduleId: moduleInfo.id, type: 'input', prompt: '問題', answer, explanation: '解説' };
}

/** The review line is appended last, once the answer is saved. */
function savedResult(container: HTMLElement): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const result = container.querySelector<HTMLElement>('.result');
    if (!result?.querySelector('.review-schedule')) throw new Error('The answer is not saved yet.');
    return result;
  }, { timeout: 4000 });
}

function render(question: Question): HTMLElement {
  const container = document.createElement('div');
  document.body.append(container);
  const session = createSession(
    { ...moduleInfo, questionIds: [question.id] },
    [question],
    { shuffle: false, autoNext: false, questionLimit: 'all', answerFormat: 'input' }
  );
  renderInlineQuiz(container, session, { onSessionChange() {}, onComplete() {} }, { store: studyStore });
  return container;
}

async function answer(container: HTMLElement, typed: string): Promise<HTMLElement> {
  const input = container.querySelector<HTMLInputElement>('input.text-input')!;
  input.value = typed;
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === '回答する')!.click();
  return savedResult(container);
}

describe('inline quiz sentence diff', () => {
  it('shows the word-level difference under the answer for a missed English sentence', async () => {
    const container = render(inputQuestion('diff-en', 'I bought my cousin a nice tie.'));
    const result = await answer(container, 'I bought a nice tie to my cousin.');

    expect(result.className).toContain('wrong');
    const diff = result.querySelector('.sentence-diff');
    expect(diff).not.toBeNull();
    expect(result.querySelector('.result-answer')?.nextElementSibling).toBe(diff);
    expect(diff?.querySelector('.sentence-diff-label')?.textContent).toBe('模範解答との違い');
    expect([...diff!.querySelectorAll('ins')].map((node) => node.lastChild?.textContent)).toEqual(['my cousin']);
    expect([...diff!.querySelectorAll('del')].map((node) => node.lastChild?.textContent)).toEqual(['to my cousin']);
    const line = diff!.querySelector('.sentence-diff-line')!.cloneNode(true) as HTMLElement;
    line.querySelectorAll('.visually-hidden').forEach((node) => node.remove());
    expect(line.textContent).toBe('I bought my cousin a nice tie to my cousin.');
    expect(diff?.textContent).not.toMatch(/文法|誤り|間違い/);
    // The existing explanation and review line remain.
    expect(container.querySelector('.correct-answer-explanation')).not.toBeNull();
    expect(result.querySelector('.review-schedule')).not.toBeNull();
  });

  it('keeps the near-miss note alongside the diff', async () => {
    const container = render(inputQuestion('diff-near', 'He has gone to Korea.'));
    const result = await answer(container, 'He has gone to Kroea.');
    expect(result.querySelector('.sentence-diff')).not.toBeNull();
    expect(result.querySelector('.near-miss-note')).not.toBeNull();
  });

  it('shows no diff for a Japanese answer', async () => {
    const container = render(inputQuestion('diff-ja', '昼食を食べ終えたところです'));
    const result = await answer(container, '昼食を食べたところです');
    expect(result.className).toContain('wrong');
    expect(result.querySelector('.sentence-diff')).toBeNull();
  });

  it('shows no diff for a single English word', async () => {
    const container = render(inputQuestion('diff-word', 'scenery'));
    const result = await answer(container, 'scene');
    expect(result.className).toContain('wrong');
    expect(result.querySelector('.sentence-diff')).toBeNull();
  });

  it('shows no diff for a correct sentence or a revealed answer', async () => {
    const correct = render(inputQuestion('diff-correct', 'I have just finished lunch.'));
    expect((await answer(correct, 'i have just finished lunch')).querySelector('.sentence-diff')).toBeNull();

    const revealed = render(inputQuestion('diff-revealed', 'I have just finished lunch.'));
    revealed.querySelector<HTMLButtonElement>('button[aria-label="答えを見る"]')!.click();
    const result = await savedResult(revealed);
    expect(result.textContent).toContain('答え表示');
    expect(result.querySelector('.sentence-diff')).toBeNull();
  });
});
