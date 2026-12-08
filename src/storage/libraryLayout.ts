import { parseLibraryLayout, type LibraryLayout } from '../core/libraryLayout';

/**
 * The user's folders and display names for the home shelf (see core/libraryLayout).
 * Per device like the other library keys; included in history backups, never synced.
 */
export const LIBRARY_LAYOUT_KEY = 'loopdeck3.library.layout.v1';

export function readLibraryLayout(): LibraryLayout {
  try {
    const stored = localStorage.getItem(LIBRARY_LAYOUT_KEY);
    return parseLibraryLayout(stored === null ? undefined : JSON.parse(stored));
  } catch {
    return parseLibraryLayout(undefined);
  }
}

/** Saves the layout. Returns false when storage refuses. */
export function writeLibraryLayout(layout: LibraryLayout): boolean {
  try {
    localStorage.setItem(LIBRARY_LAYOUT_KEY, JSON.stringify(parseLibraryLayout(layout)));
    return true;
  } catch {
    return false;
  }
}
