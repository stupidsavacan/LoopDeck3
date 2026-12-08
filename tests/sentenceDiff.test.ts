import { describe, expect, it } from 'vitest';
import type { InputQuestion } from '../src/core/models';
import { buildSentenceDiff } from '../src/core/sentenceDiff';

function question(answer: string, extra: Partial<InputQuestion> = {}): InputQuestion {
  return { id: 'q', moduleId: 'english', type: 'input', prompt: '和文', answer, ...extra };
}

/** Compact notation: [+word] is missing from the learner, [-word] is the learner's extra word. */
function render(answer: string, typed: string, extra: Partial<InputQuestion> = {}): string | undefined {
  const diff = buildSentenceDiff(question(answer, extra), typed);
  if (!diff) return undefined;
  const text = diff.parts.map((part) => (part.kind === 'same' ? part.text : part.kind === 'missing' ? `[+${part.text}]` : `[-${part.text}]`));
  return `${text.join(' ')}${diff.ending}`;
}

describe('buildSentenceDiff', () => {
  it('returns no diff for an identical sentence', () => {
    expect(render('I have just finished lunch.', 'I have just finished lunch.')).toBeUndefined();
  });

  it('marks a word the learner left out', () => {
    expect(render('I have just finished lunch.', 'I have finished lunch.')).toBe('I have [+just] finished lunch.');
  });

  it('marks a word the learner added', () => {
    expect(render('He has gone to Korea.', 'He has already gone to Korea.')).toBe('He has [-already] gone to Korea.');
  });

  it('shows a replaced word as struck then inserted', () => {
    expect(render('He has gone to Korea.', 'He has went to Korea.')).toBe('He has [-went] [+gone] to Korea.');
  });

  it('shows a moved phrase as missing in one place and extra in another', () => {
    expect(render('I bought my cousin a nice tie.', 'I bought a nice tie to my cousin.')).toBe(
      'I bought [+my] [+cousin] a nice tie [-to] [-my] [-cousin].'
    );
  });

  it('ignores case, curly quotes, final punctuation and surrounding commas when matching', () => {
    expect(render("Yes, I don't like it.", "yes I don’t like it")).toBeUndefined();
    expect(render('Have you ever been to Scotland?', 'have you ever been to scotland')).toBeUndefined();
    expect(render('Well, she said "hello" to me!', 'Well she said “hello” to me.')).toBeUndefined();
  });

  it('keeps the original spelling of each sentence for display', () => {
    const diff = buildSentenceDiff(question("I don't know Tom."), 'i dont know tom');
    expect(diff?.parts).toEqual([
      { kind: 'same', text: 'I' },
      { kind: 'extra', text: 'dont' },
      { kind: 'missing', text: "don't" },
      { kind: 'same', text: 'know' },
      { kind: 'same', text: 'Tom' }
    ]);
    expect(diff?.ending).toBe('.');
  });

  it('treats contractions as plain words', () => {
    expect(render('I do not know him.', "I don't know him.")).toBe("I [-don't] [+do] [+not] know him.");
  });

  it('compares with the closest accepted answer', () => {
    const extra = { acceptableAnswers: ['I bought a nice tie for my cousin.'] };
    const diff = buildSentenceDiff(question('I bought my cousin a nice tie.', extra), 'I bought a nice tie to my cousin.');
    expect(diff?.target).toBe('I bought a nice tie for my cousin.');
    expect(render('I bought my cousin a nice tie.', 'I bought a nice tie to my cousin.', extra)).toBe(
      'I bought a nice tie [-to] [+for] my cousin.'
    );
  });

  it('respects acceptedAnswers taking precedence over acceptableAnswers', () => {
    const diff = buildSentenceDiff(
      question('She is taller than me.', {
        acceptedAnswers: ['She is taller than me.', 'She is taller than I am.'],
        acceptableAnswers: ['She is more tall than me.']
      }),
      'She is more taller than I am.'
    );
    expect(diff?.target).toBe('She is taller than I am.');
  });

  it('returns no diff for single words, short phrases and Japanese answers', () => {
    expect(render('apple', 'apples')).toBeUndefined();
    expect(render('look after', 'look for')).toBeUndefined();
    expect(render('私は昼食を食べ終えたところです。', '私は昼食を食べたところです。')).toBeUndefined();
    expect(render('東京 大阪 名古屋', '東京 大阪 京都')).toBeUndefined();
  });

  it('returns no diff when the learner did not type an English sentence', () => {
    expect(render('I have just finished lunch.', '昼食を食べ終えた')).toBeUndefined();
    expect(render('I have just finished lunch.', '   ')).toBeUndefined();
  });
});
