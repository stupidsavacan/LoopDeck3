// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveActivePacks } from '../src/packs/packResolver';
import { renderImportScreen } from '../src/screens/importScreen';
import { studyStore } from '../src/storage/studyRepository';
import { screenContext } from './support/screenContext';

type UpdateWindow = Window & { LoopDeckUpdate?: { checkForUpdate(): void; installedVersion(): string } };

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window as UpdateWindow, 'LoopDeckUpdate');
  document.body.replaceChildren();
});

async function render(): Promise<HTMLElement> {
  vi.spyOn(studyStore, 'getImportedPacks').mockResolvedValue([]);
  const root = document.createElement('div');
  await renderImportScreen(screenContext({ root, catalog: resolveActivePacks([]) }));
  return root;
}

describe('教材タブの「更新を確認」', () => {
  it('is not offered in browsers (no Android release bridge)', async () => {
    const root = await render();
    expect(root.querySelector('.app-update-card')).toBeNull();
    expect(root.textContent).not.toContain('更新を確認');
  });

  it('is the last card in the Android release app and asks the app to check', async () => {
    const checkForUpdate = vi.fn();
    (window as UpdateWindow).LoopDeckUpdate = { checkForUpdate, installedVersion: () => '0.3.1+51.1.abcdef0' };
    const root = await render();
    const card = root.querySelector('.app-update-card');
    expect(card).not.toBeNull();
    expect(card?.parentElement?.lastElementChild).toBe(card);
    expect(card?.textContent).toContain('このアプリ: 0.3.1+51.1.abcdef0');
    const check = [...card!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '更新を確認')!;
    check.onclick?.call(check, new MouseEvent('click') as PointerEvent);
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
  });
});
