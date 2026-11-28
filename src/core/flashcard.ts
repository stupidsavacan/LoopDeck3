import type { Question } from './models';
import { missedSessionQuestions, restartSession, type QuizSession } from './sessionEngine';

export type FlashcardGesture = 'flip' | 'known' | 'again' | 'none';

export function resolveFlashcardGesture(dx: number, dy: number, duration: number, moved: boolean): FlashcardGesture {
  const dt = Math.max(1, duration);
  const tap = !moved && Math.hypot(dx, dy) < 9 && dt < 500;
  // A tap's tiny coordinate jitter and vertical scrolling must not self-grade a card.
  if (!tap && Math.abs(dx) > Math.abs(dy) && (Math.abs(dx) > 105 || Math.abs(dx / dt) > 0.68)) return dx > 0 ? 'known' : 'again';
  return tap ? 'flip' : 'none';
}

/** Preserve the round's concrete queue directions, including mixed and explicit sides. */
export function restartFlashcardSession(session: QuizSession, onlyAgain: boolean, now = Date.now()): QuizSession {
  const queue = onlyAgain ? missedSessionQuestions(session, (attempt) => attempt.result === 'wrong') : [...session.queue];
  return restartSession(session, queue, now);
}


/** Display-only terms. Keep the already-resolved direction and never change answer judging. */
export function getFlashcardFaceTerms(question: Question, front: boolean, original: Question, primary: string): string[] {
  const unique = (values: string[]) => [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  if (question.type === 'multi_select') return [primary];

  // Automatic reversal joins/filter meanings for quiz prompts. Recover the original
  // canonical meanings for the card only, including annotations such as "(with ...)".
  if (front && question.autoReversed && original.type === 'input' && original.prompt === question.answer) {
    const terms = unique([original.answer, ...(original.acceptableAnswers ?? [])]);
    if (terms.length > 1) return terms;
  }

  const mode = question.activeStudyMode;
  const side =
    mode === 'front_to_back'
      ? front ? question.sides?.front : question.sides?.back
      : mode === 'back_to_front'
        ? front ? question.sides?.back : question.sides?.front
        : undefined;
  const aliases = front ? (side?.text === primary ? side.acceptableAnswers ?? [] : []) : question.acceptableAnswers ?? [];
  const canonical =
    original.type !== 'multi_select' && original.answer === primary && (!front || side?.text === primary)
      ? original.acceptableAnswers ?? []
      : [];
  const terms = unique([primary, ...aliases, ...canonical]);
  return terms.length > 1 ? terms : [primary];
}

export function flashcardMeaningNumber(index: number): string {
  const n = index + 1;
  if (n <= 20) return String.fromCodePoint(0x2460 + index);
  if (n <= 35) return String.fromCodePoint(0x3251 + n - 21);
  if (n <= 50) return String.fromCodePoint(0x32b1 + n - 36);
  return `(${n})`;
}
