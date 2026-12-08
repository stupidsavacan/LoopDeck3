import { getAcceptedAnswers } from './answerJudge';
import type { ChoiceQuestion, InputQuestion } from './models';

/**
 * Word-level comparison between a typed English sentence and the model answer.
 * It is a reading aid shown after a miss; judging and scoring never use it.
 */
interface SentenceDiffPart {
  /** `missing`: in the model answer only. `extra`: in the learner's sentence only. */
  kind: 'same' | 'missing' | 'extra';
  text: string;
}

interface SentenceDiff {
  /** The model sentence the learner's answer was compared with. */
  target: string;
  parts: SentenceDiffPart[];
  /** Sentence-final punctuation of the model answer, shown once after all parts. */
  ending: string;
}

interface Word {
  text: string;
  key: string;
}

const NON_LATIN_SCRIPT = /[぀-ヿ㐀-鿿가-힯ｦ-ﾟ]/;
const LATIN_LETTER = /[A-Za-zÀ-ɏ]/;
const MIN_SENTENCE_WORDS = 3;
const SENTENCE_ENDING = /[.!?。．！？…]+$/u;
const EDGE_PUNCTUATION = /^\p{P}+|\p{P}+$/gu;

function sameQuotes(value: string): string {
  return value.replace(/[‘’‚‛′＇]/g, "'").replace(/[“”„‟″＂]/g, '"');
}

function wordKey(text: string): string {
  const plain = sameQuotes(text.normalize('NFKC')).toLowerCase();
  return plain.replace(EDGE_PUNCTUATION, '') || plain;
}

function splitWords(value: string): string[] {
  return value.trim().split(/\s+/).filter(Boolean);
}

function isEnglishSentence(value: string): boolean {
  if (NON_LATIN_SCRIPT.test(value)) return false;
  return splitWords(value).filter((word) => LATIN_LETTER.test(word)).length >= MIN_SENTENCE_WORDS;
}

/** Words keep their original spelling for display; the final word drops its sentence-ending mark. */
function tokenize(value: string): { words: Word[]; ending: string } {
  const texts = splitWords(value);
  let ending = '';
  const last = texts.length - 1;
  const match = last >= 0 ? SENTENCE_ENDING.exec(texts[last]) : null;
  if (match && match.index > 0) {
    ending = match[0];
    texts[last] = texts[last].slice(0, match.index);
  }
  return { words: texts.map((text) => ({ text, key: wordKey(text) })), ending };
}

/** lcs[i][j] is the longest common word run of target[i..] and learner[j..]. */
function lcsTable(target: Word[], learner: Word[]): number[][] {
  const table = Array.from({ length: target.length + 1 }, () => new Array<number>(learner.length + 1).fill(0));
  for (let i = target.length - 1; i >= 0; i -= 1) {
    for (let j = learner.length - 1; j >= 0; j -= 1) {
      table[i][j] = target[i].key === learner[j].key ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  return table;
}

/** Learner-only words come before model-only words in each gap, so a swap reads "struck, then the right word". */
function diffWords(target: Word[], learner: Word[], table: number[][]): SentenceDiffPart[] {
  const parts: SentenceDiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < target.length || j < learner.length) {
    if (i < target.length && j < learner.length && target[i].key === learner[j].key) {
      parts.push({ kind: 'same', text: target[i].text });
      i += 1;
      j += 1;
    } else if (j < learner.length && (i >= target.length || table[i][j + 1] >= table[i + 1][j])) {
      parts.push({ kind: 'extra', text: learner[j].text });
      j += 1;
    } else {
      parts.push({ kind: 'missing', text: target[i].text });
      i += 1;
    }
  }
  return parts;
}

/**
 * For a typed answer whose model answer is an English sentence, compares the learner's words with the
 * closest accepted sentence. Returns undefined for single words, non-English answers, non-English input
 * and inputs that differ only in case, quotes or punctuation.
 */
export function buildSentenceDiff(question: InputQuestion | ChoiceQuestion, typed: string): SentenceDiff | undefined {
  if (!isEnglishSentence(question.answer) || NON_LATIN_SCRIPT.test(typed) || !LATIN_LETTER.test(typed)) return undefined;
  const learner = tokenize(typed).words;
  let best: { diff: SentenceDiff; similarity: number } | undefined;
  for (const candidate of getAcceptedAnswers(question)) {
    if (!isEnglishSentence(candidate)) continue;
    const { words, ending } = tokenize(candidate);
    const table = lcsTable(words, learner);
    const similarity = (2 * table[0][0]) / (words.length + learner.length);
    if (best && similarity <= best.similarity) continue;
    best = { diff: { target: candidate, parts: diffWords(words, learner, table), ending }, similarity };
  }
  if (!best || best.diff.parts.every((part) => part.kind === 'same')) return undefined;
  return best.diff;
}
