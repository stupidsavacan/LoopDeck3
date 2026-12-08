import { emptyLibraryLayout, type LibraryLayout } from './libraryLayout';
import type { FolderInfo, LoopDeckPack, ModuleInfo } from './models';

export type HomeFolder = {
  /** authored = a pack folder; user = a folder of the library layout; fallback = その他. */
  kind: 'authored' | 'fallback' | 'user';
  id: string;
  title: string;
  description: string;
  moduleIds: string[];
  tags: string[];
};

export type HomeModuleSearchMeta = {
  subtitle?: string;
  description?: string;
  tags?: string[];
};

const OTHER_HOME_FOLDER: FolderInfo = {
  id: 'other',
  title: 'その他',
  description: '追加で読み込んだ教材',
  tags: ['追加教材', 'LoopDeck']
};

const USER_FOLDER_DESCRIPTION = '自分でまとめた教材';

function cleanId(id: unknown): string {
  return typeof id === 'string' ? id.trim() : '';
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function unique(values: unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function folderTags(folder: Pick<FolderInfo, 'tags'>, modules: ModuleInfo[]): string[] {
  if (stringList(folder.tags).length) return stringList(folder.tags);
  return unique(modules.flatMap((module) => [module.subject, ...stringList(module.tags)])).slice(0, 8);
}

/** Applies the layout's explicit order; folders it does not list keep their default place after the listed ones. */
function ordered(folders: HomeFolder[], order: readonly string[] | undefined): HomeFolder[] {
  if (!order?.length) return folders;
  const rank = new Map(order.map((id, index) => [id, index]));
  const listed = folders.filter((folder) => rank.has(folder.id)).sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return [...listed, ...folders.filter((folder) => !rank.has(folder.id))];
}

/**
 * Home follows the same weak-to-strong precedence used by pack resolution:
 * later packs replace metadata for an existing folder id while the folder keeps
 * its first position in the shelf order.
 *
 * The library layout is applied first: user folders claim their modules (ids that no
 * longer exist are skipped) and come before pack folders unless `layout.order` says
 * otherwise. The remaining modules stay in their pack folders, and a pack folder left
 * empty is hidden. User folders are returned even when empty so the organizer can show them.
 */
export function buildHomeFolders(
  packs: LoopDeckPack[],
  visibleModules: ModuleInfo[],
  layout: LibraryLayout = emptyLibraryLayout()
): HomeFolder[] {
  const visibleIds = new Set(visibleModules.map((module) => module.id));
  const modulesById = new Map(visibleModules.map((module) => [module.id, module]));
  const moduleIdsByFolder = new Map<string, string[]>();

  for (const module of visibleModules) {
    const folderId = cleanId(module.folderId);
    if (!folderId) continue;
    const ids = moduleIdsByFolder.get(folderId) ?? [];
    ids.push(module.id);
    moduleIdsByFolder.set(folderId, ids);
  }

  const folderById = new Map<string, FolderInfo>();
  const folderOrder: string[] = [];
  for (const pack of packs) {
    for (const folder of pack.folders ?? []) {
      const id = cleanId(folder.id);
      if (!id) continue;
      if (!folderById.has(id)) folderOrder.push(id);
      folderById.set(id, { ...folder, id, title: folder.title || id });
    }
  }

  const placed = new Set<string>();
  const modulesOf = (moduleIds: string[]) =>
    moduleIds.map((moduleId) => modulesById.get(moduleId)).filter((module): module is ModuleInfo => Boolean(module));
  const folders: HomeFolder[] = [];
  const userIds = new Set<string>();
  for (const folder of layout.folders) {
    // A pack folder with the same id keeps that id; this user folder's modules then stay in their pack folders.
    if (folderById.has(folder.id) || folder.id === OTHER_HOME_FOLDER.id || userIds.has(folder.id)) continue;
    userIds.add(folder.id);
    const moduleIds = unique(folder.moduleIds).filter((id) => visibleIds.has(id) && !placed.has(id));
    for (const moduleId of moduleIds) placed.add(moduleId);
    folders.push({
      kind: 'user',
      id: folder.id,
      title: folder.title,
      description: USER_FOLDER_DESCRIPTION,
      moduleIds,
      tags: folderTags({}, modulesOf(moduleIds))
    });
  }

  for (const folderId of folderOrder) {
    const folder = folderById.get(folderId);
    if (!folder) continue;
    const moduleIds = unique(moduleIdsByFolder.get(folderId) ?? []).filter((id) => visibleIds.has(id) && !placed.has(id));
    if (!moduleIds.length) continue;

    for (const moduleId of moduleIds) placed.add(moduleId);
    folders.push({
      kind: 'authored',
      id: folder.id,
      title: folder.title,
      description: folder.description ?? '追加で読み込んだ教材',
      moduleIds,
      tags: folderTags(folder, modulesOf(moduleIds))
    });
  }

  const fallbackIds = visibleModules.filter((module) => !placed.has(module.id)).map((module) => module.id);
  if (fallbackIds.length) {
    folders.push({
      kind: 'fallback',
      id: OTHER_HOME_FOLDER.id,
      title: OTHER_HOME_FOLDER.title,
      description: OTHER_HOME_FOLDER.description ?? '',
      moduleIds: fallbackIds,
      tags: folderTags(OTHER_HOME_FOLDER, modulesOf(fallbackIds))
    });
  }

  return ordered(folders, layout.order);
}

export function homeModuleMatches(module: ModuleInfo, query: string, meta: HomeModuleSearchMeta = {}): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const text = [
    module.title,
    module.originalTitle,
    module.subject,
    module.subtitle,
    module.description,
    ...stringList(module.tags),
    meta.subtitle,
    meta.description,
    ...stringList(meta.tags)
  ]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(' ')
    .toLowerCase();

  return text.includes(needle);
}
