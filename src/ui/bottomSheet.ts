import { el } from './dom';

export interface BottomSheet {
  dialog: HTMLDialogElement;
  /** Replace this element's children to change what the sheet shows. */
  body: HTMLElement;
  close(): void;
}

/**
 * A modal sheet rising from the bottom. A native <dialog> keeps focus inside it; Escape, a tap on
 * the backdrop and leaving the route close it, and focus returns to the control that opened it.
 */
export function openBottomSheet(label: string, onClose?: () => void): BottomSheet {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const dialog = el('dialog', 'bottom-sheet');
  dialog.setAttribute('aria-label', label);
  const body = el('div', 'bottom-sheet-body');
  dialog.append(sheetHandle(dialog, close), body);

  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    window.removeEventListener('hashchange', close);
    window.removeEventListener('popstate', close);
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
    removeAfterExit(dialog);
    if (opener?.isConnected) opener.focus();
    onClose?.();
  }

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });
  // A click whose target is the dialog itself landed on the backdrop, outside the sheet's content.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  window.addEventListener('hashchange', close);
  window.addEventListener('popstate', close);

  document.body.append(dialog);
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  return { dialog, body, close };
}

/** The longest closing slide motion.css gives a sheet, plus slack; removal never waits longer. */
const EXIT_LIMIT_MS = 400;

/**
 * Takes a closed sheet out of the page once its closing slide (if any) has played. The dialog is already
 * closed, so it no longer traps focus or takes taps; only the element waits. Without the Web Animations API,
 * or with no motion, it goes at once.
 */
function removeAfterExit(dialog: HTMLDialogElement): void {
  const running = typeof dialog.getAnimations === 'function' ? dialog.getAnimations({ subtree: true }) : [];
  if (!running.length) {
    dialog.remove();
    return;
  }
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    dialog.remove();
  };
  window.setTimeout(remove, EXIT_LIMIT_MS);
  void Promise.allSettled(running.map((animation) => animation.finished)).then(remove);
}

/** Moves focus to the sheet's first text field, or else its first button. */
export function focusSheet(sheet: BottomSheet): void {
  const target = sheet.body.querySelector<HTMLElement>('input[type="text"], input:checked, button');
  target?.focus();
}

/** Only the handle captures drags, leaving the scrollable sheet body alone. */
export function sheetHandle(dialog: HTMLDialogElement, close: () => void): HTMLElement {
  const handle = el('div', 'bottom-sheet-grab');
  let pointer: number | undefined;
  let startY = 0;
  function reset() {
    pointer = undefined;
    dialog.classList.remove('dragging');
    dialog.style.removeProperty('translate');
  }
  handle.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0 || pointer !== undefined) return;
    handle.setPointerCapture(event.pointerId);
    dialog.classList.add('dragging');
    pointer = event.pointerId;
    startY = event.clientY;
  };
  handle.onpointermove = (event) => {
    if (event.pointerId !== pointer) return;
    dialog.style.translate = '0 ' + Math.max(0, event.clientY - startY) + 'px';
  };
  handle.onpointerup = (event) => {
    if (event.pointerId !== pointer) return;
    reset();
    if (event.clientY - startY >= 56) close();
  };
  handle.onlostpointercapture = (event) => {
    if (event.pointerId === pointer) reset();
  };
  dialog.addEventListener('close', reset);
  return handle;
}
