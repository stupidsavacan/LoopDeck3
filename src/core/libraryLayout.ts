/**
 * The user's own arrangement of the home shelf, kept apart from the packs.
 *
 * Packs, module ids and question ids are never rewritten: user folders only claim
 * module ids, and display names only override a module's title on this device.
 * Every operation here is pure and returns a new layout.
 */

export interface LibraryFolder {
  /** `u_` + random; never a pack folder id. */
  id: string;
  title: string;
  moduleIds: string[];
}

export interface LibraryLayout {
  version: 1;
  /** User folders in shelf order. A module id appears in at most one folder. */
  folders: LibraryFolder[];
  /** Optional explicit shelf order of folder ids (user or pack); unlisted folders keep their default place. */
  order?: string[];
  /** Display-only module names, keyed by module id. */
  moduleTitles: Record<string, string>;
}

const USER_FOLDER_PREFIX = 'u_';
export const MAX_LIBRARY_TITLE_LENGTH = 60;
const MAX_FOLDERS = 200;
const MAX_ID_LENGTH = 200;
const MAX_MODULES_PER_FOLDER = 5000;
const MAX_MODULE_TITLES = 5000;
const USER_FOLDER_ID = /^u_[A-Za-z0-9_-]{1,64}$/;

export function emptyLibraryLayout(): LibraryLayout {
  return { version: 1, folders: [], moduleTitles: {} };
}

export function isUserFolderId(value: unknown): value is string {
  return typeof value === 'string' && USER_FOLDER_ID.test(value);
}

/** Trims and shortens a folder or module name; empty means "no name". */
export function cleanLibraryTitle(value: unknown): string {
  if (typeof value !== 'string') return '';
  return Array.from(value.replace(/\s+/g, ' ').trim()).slice(0, MAX_LIBRARY_TITLE_LENGTH).join('');
}

function cleanModuleId(value: unknown): string {
  return typeof value === 'string' && value.trim() && value.length <= MAX_ID_LENGTH ? value.trim() : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a stored or restored layout, dropping anything malformed instead of failing.
 * Duplicate folder ids keep the first folder; a module claimed twice stays in the first folder.
 */
export function parseLibraryLayout(value: unknown): LibraryLayout {
  if (!isRecord(value) || value.version !== 1) return emptyLibraryLayout();
  const folders: LibraryFolder[] = [];
  const folderIds = new Set<string>();
  const claimed = new Set<string>();
  for (const raw of Array.isArray(value.folders) ? value.folders.slice(0, MAX_FOLDERS) : []) {
    if (!isRecord(raw) || !isUserFolderId(raw.id) || folderIds.has(raw.id)) continue;
    folderIds.add(raw.id);
    const moduleIds: string[] = [];
    for (const item of Array.isArray(raw.moduleIds) ? raw.moduleIds.slice(0, MAX_MODULES_PER_FOLDER) : []) {
      const moduleId = cleanModuleId(item);
      if (!moduleId || claimed.has(moduleId)) continue;
      claimed.add(moduleId);
      moduleIds.push(moduleId);
    }
    folders.push({ id: raw.id, title: cleanLibraryTitle(raw.title) || '新しいフォルダ', moduleIds });
  }

  const moduleTitles: Record<string, string> = {};
  if (isRecord(value.moduleTitles)) {
    for (const [moduleId, title] of Object.entries(value.moduleTitles).slice(0, MAX_MODULE_TITLES)) {
      const id = cleanModuleId(moduleId);
      const name = cleanLibraryTitle(title);
      if (id && name) moduleTitles[id] = name;
    }
  }

  const layout: LibraryLayout = { version: 1, folders, moduleTitles };
  if (Array.isArray(value.order)) {
    const order = [...new Set(value.order.map(cleanModuleId).filter(Boolean))].slice(0, MAX_FOLDERS * 4);
    if (order.length) layout.order = order;
  }
  return layout;
}

/** A fresh user folder id; `random` is injectable for tests. */
export function newUserFolderId(existing: Iterable<string> = [], random: () => number = Math.random): string {
  const taken = new Set(existing);
  for (;;) {
    const id = `${USER_FOLDER_PREFIX}${Date.now().toString(36)}${Math.floor(random() * 36 ** 6)
      .toString(36)
      .padStart(6, '0')}`;
    if (!taken.has(id)) return id;
  }
}

function withoutModules(folders: LibraryFolder[], moduleIds: ReadonlySet<string>): LibraryFolder[] {
  return folders.map((folder) => ({ ...folder, moduleIds: folder.moduleIds.filter((id) => !moduleIds.has(id)) }));
}

/**
 * Adds a user folder holding `moduleIds` (taken away from any other user folder).
 * `replaceFolderIds` are user folders that become this one, e.g. merge sources: they are removed
 * and the new folder takes the shelf position of the first of them.
 */
export function addUserFolder(
  layout: LibraryLayout,
  folder: LibraryFolder,
  replaceFolderIds: readonly string[] = []
): LibraryLayout {
  const title = cleanLibraryTitle(folder.title) || '新しいフォルダ';
  const moduleIds = [...new Set(folder.moduleIds)];
  const replaced = new Set(replaceFolderIds);
  const rest = withoutModules(layout.folders, new Set(moduleIds));
  const position = rest.findIndex((item) => replaced.has(item.id));
  const kept = rest.filter((item) => !replaced.has(item.id) && item.id !== folder.id);
  const index = position < 0 ? kept.length : rest.slice(0, position).filter((item) => !replaced.has(item.id)).length;
  kept.splice(index, 0, { id: folder.id, title, moduleIds });
  const order = layout.order?.filter((id) => !replaced.has(id));
  return { ...layout, folders: kept, ...(order ? { order } : {}) };
}

export function renameUserFolder(layout: LibraryLayout, folderId: string, title: string): LibraryLayout {
  const name = cleanLibraryTitle(title);
  if (!name) return layout;
  return { ...layout, folders: layout.folders.map((folder) => (folder.id === folderId ? { ...folder, title: name } : folder)) };
}

/** Removes a user folder; its modules fall back to their own pack folders. */
export function dissolveUserFolder(layout: LibraryLayout, folderId: string): LibraryLayout {
  const order = layout.order?.filter((id) => id !== folderId);
  return { ...layout, folders: layout.folders.filter((folder) => folder.id !== folderId), ...(order ? { order } : {}) };
}

/** Puts a module into a user folder, or with `undefined` back into its pack folder. */
export function moveModule(layout: LibraryLayout, moduleId: string, folderId: string | undefined): LibraryLayout {
  const folders = withoutModules(layout.folders, new Set([moduleId]));
  if (folderId === undefined) return { ...layout, folders };
  return {
    ...layout,
    folders: folders.map((folder) => (folder.id === folderId ? { ...folder, moduleIds: [...folder.moduleIds, moduleId] } : folder))
  };
}

/** Sets a display name; an empty name or the original title removes the override. */
export function setModuleTitle(layout: LibraryLayout, moduleId: string, title: string | undefined, originalTitle?: string): LibraryLayout {
  const name = cleanLibraryTitle(title);
  const moduleTitles = { ...layout.moduleTitles };
  if (!name || name === originalTitle) delete moduleTitles[moduleId];
  else moduleTitles[moduleId] = name;
  return { ...layout, moduleTitles };
}

/**
 * Backup merge: current folders and names stay as they are; incoming folders with new ids are
 * appended without the modules a current folder already holds, and incoming names fill gaps.
 */
export function mergeLibraryLayouts(current: LibraryLayout, incoming: LibraryLayout): LibraryLayout {
  const ids = new Set(current.folders.map((folder) => folder.id));
  const claimed = new Set(current.folders.flatMap((folder) => folder.moduleIds));
  const added: LibraryFolder[] = [];
  for (const folder of incoming.folders) {
    if (ids.has(folder.id)) continue;
    ids.add(folder.id);
    const moduleIds = folder.moduleIds.filter((id) => !claimed.has(id));
    for (const id of moduleIds) claimed.add(id);
    added.push({ ...folder, moduleIds });
  }
  return {
    ...current,
    folders: [...current.folders, ...added],
    moduleTitles: { ...incoming.moduleTitles, ...current.moduleTitles }
  };
}
