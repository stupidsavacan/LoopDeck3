import { button, el } from './dom';
import { createUiIcon, type UiIconName } from './icons';

export type BottomNavSection = 'home' | 'review' | 'graphs' | 'import';

interface BottomNavItem {
  id: BottomNavSection;
  label: string;
  icon: UiIconName;
  action: () => void;
}

export interface BottomNavTargets {
  home: () => void;
  review: () => void;
  graphs: () => void;
  import: () => void;
}

export function isBottomNavSection(value: string): value is BottomNavSection {
  return value === 'home' || value === 'review' || value === 'graphs' || value === 'import';
}

export function renderBottomNav(current: BottomNavSection | undefined, targets: BottomNavTargets): HTMLElement {
  const nav = el('nav', 'bottom-nav');
  nav.setAttribute('aria-label', '主要ナビゲーション');
  // Only the wide-screen sidebar shows the app name; the phone bar has no room for it.
  const brand = el('span', 'bottom-nav-brand', 'LoopDeck');
  brand.append(el('b', '', '3'));
  brand.setAttribute('aria-hidden', 'true');
  nav.append(brand);

  const items: BottomNavItem[] = [
    { id: 'home', label: 'ホーム', icon: 'home', action: targets.home },
    { id: 'review', label: '復習', icon: 'review', action: targets.review },
    { id: 'graphs', label: '分析', icon: 'chart', action: targets.graphs },
    { id: 'import', label: '教材', icon: 'tray', action: targets.import }
  ];

  for (const item of items) {
    const navButton = button('', current === item.id ? 'bottom-nav-item active' : 'bottom-nav-item');
    navButton.setAttribute('aria-label', item.label);
    if (current === item.id) navButton.setAttribute('aria-current', 'page');

    const icon = el('span', 'bottom-nav-icon');
    icon.append(createUiIcon(item.icon, 'bottom-nav-svg'));
    navButton.append(icon, el('span', 'bottom-nav-label', item.label));
    navButton.onclick = () => {
      if (current !== item.id) item.action();
    };
    nav.append(navButton);
  }

  return nav;
}

/**
 * A screen that redraws itself (after a session ends, or a scope switch) clears the whole root,
 * navigation included; only a route change builds the navigation again. Call this before the redraw
 * and the returned function after it to put the same navigation (and sidebar) back.
 */
export function keepBottomNav(root: HTMLElement, isCurrent: () => boolean): () => void {
  const nav = root.querySelector<HTMLElement>(':scope > .bottom-nav');
  return () => {
    if (nav && isCurrent() && !nav.isConnected) root.append(nav);
  };
}
