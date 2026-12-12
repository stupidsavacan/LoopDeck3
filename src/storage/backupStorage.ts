import { recordBackupSyncExclusions } from './cloudRecords';
import { clearBrowserStudyState } from './browserStudyState';
import { validateBackupPayload, validateBackupRelationships } from './backupValidator';
import { USER_DATA_STORES, type LocalDatabase } from './indexedDb';
import { installedOrder, putPacksInInstallOrder, recoverStoredPacks } from './packStorage';
import type { Attempt, ReviewCard, ReviewLog } from '../core/models';
import type { BackupImportMode } from './storageTypes';
import { retiredQuestionIds, retireQuestionLearningState } from './packLearningState';
import type { StoredPackAsset } from './storageTypes';
import { writeNewContentEpoch } from './packEpoch';
import { mergeLibraryLayouts, type LibraryLayout } from '../core/libraryLayout';
import { readLibraryLayout, writeLibraryLayout } from './libraryLayout';

const cardKey = (card: ReviewCard): string => JSON.stringify([card.questionId, card.questionMode ?? 'as_stored']);

function updatedTime(card: ReviewCard): number {
  const time = Date.parse(card.updatedAt);
  return Number.isFinite(time) ? time : 0;
}

/** Incoming cards that would roll back a schedule this device has advanced since the backup was taken. */
function staleIncomingCards(current: readonly ReviewCard[], incoming: readonly ReviewCard[]): Set<string> {
  const local = new Map(current.map((card) => [cardKey(card), card]));
  const stale = new Set<string>();
  for (const card of incoming) {
    const existing = local.get(cardKey(card));
    if (existing && updatedTime(existing) > updatedTime(card)) stale.add(cardKey(card));
  }
  return stale;
}

const cardKey = (card: ReviewCard): string => JSON.stringify([card.questionId, card.questionMode ?? 'as_stored']);

function updatedTime(card: ReviewCard): number {
  const time = Date.parse(card.updatedAt);
  return Number.isFinite(time) ? time : 0;
}

/** Incoming cards that would roll back a schedule this device has advanced since the backup was taken. */
function staleIncomingCards(current: readonly ReviewCard[], incoming: readonly ReviewCard[]): Set<string> {
  const local = new Map(current.map((card) => [cardKey(card), card]));
  const stale = new Set<string>();
  for (const card of incoming) {
    const existing = local.get(cardKey(card));
    if (existing && updatedTime(existing) > updatedTime(card)) stale.add(cardKey(card));
  }
  return stale;
}

function mergedRows<T>(current: T[], incoming: T[], key: (row: T) => string): T[] {
  return [...new Map([...current, ...incoming].map((row) => [key(row), row])).values()];
}

export async function importBackup(database: LocalDatabase, rawBackup: unknown, mode: BackupImportMode): Promise<void> {
  if (mode !== 'merge' && mode !== 'replace') throw new Error('Explicit backup import mode is required.');
  const backup = validateBackupPayload(rawBackup);
  let restoreError: unknown;
  let staleCards = new Set<string>();
  try {
    await database.transact(
      [...USER_DATA_STORES, 'packSync', 'cloudOutbox', 'cloudStaging', ...(mode === 'replace' ? (['contentMetadata'] as const) : [])],
      'readwrite',
      (tx) => {
        recordBackupSyncExclusions(
          tx,
          backup.importedPacks.map((p) => p.packId),
          mode === 'replace'
        );
        const packsRequest = tx.objectStore('packs').getAll();
        const attemptsRequest = tx.objectStore('attempts').getAll() as IDBRequest<Attempt[]>;
        const cardsRequest = tx.objectStore('reviewCards').getAll() as IDBRequest<ReviewCard[]>;
        const assetsRequest = tx.objectStore('packAssets').getAll() as IDBRequest<StoredPackAsset[]>;
        const logsRequest = tx.objectStore('reviewLogs').getAll() as IDBRequest<ReviewLog[]>;
        // These requests run in order; validation and writes happen after all reads
        // inside the same serialized transaction, including concurrent imports.
        logsRequest.onsuccess = () => {
          try {
            const existingPacks =
              mode === 'merge' ? recoverStoredPacks(packsRequest.result.sort((a, b) => installedOrder(a) - installedOrder(b))) : [];
            const incomingPackIds = new Set(backup.importedPacks.map((pack) => pack.packId));
            const combinedPacks = [...existingPacks.filter((pack) => !incomingPackIds.has(pack.packId)), ...backup.importedPacks];
            const retiredIds = mode === 'merge' ? retiredQuestionIds(existingPacks, combinedPacks) : new Set<string>();
            if (mode === 'merge') {
              const oldAssets = new Map(assetsRequest.result.map((asset) => [asset.assetId, asset.dataUrl]));
              const changedAssets = new Set(
                (backup.importedPackAssets ?? [])
                  .filter((asset) => oldAssets.has(asset.assetId) && oldAssets.get(asset.assetId) !== asset.dataUrl)
                  .map((asset) => JSON.stringify([asset.packId, asset.path]))
              );
              for (const pack of existingPacks)
                for (const question of pack.questions) {
                  if (question.imageAsset && changedAssets.has(JSON.stringify([pack.packId, question.imageAsset])))
                    retiredIds.add(question.id);
                }
            }
            const localCards = mode === 'merge' ? cardsRequest.result.filter((row) => !retiredIds.has(row.questionId)) : [];
            // Attempts and logs are history and simply union; a card is current state, so the newer one wins.
            staleCards = staleIncomingCards(localCards, backup.reviewCards ?? []);
            validateBackupRelationships(
              {
                ...backup,
                attempts: mergedRows(
                  mode === 'merge'
                    ? attemptsRequest.result.map((row) => (retiredIds.has(row.questionId) ? { ...row, contentRetired: true } : row))
                    : [],
                  backup.attempts,
                  (row) => row.attemptId
                ),
                reviewCards: mergedRows(
                  localCards,
                  (backup.reviewCards ?? []).filter((card) => !staleCards.has(cardKey(card))),
                  cardKey
                ),
                reviewLogs: mergedRows(
                  mode === 'merge' ? logsRequest.result.filter((row) => !retiredIds.has(row.questionId)) : [],
                  backup.reviewLogs ?? [],
                  (row) => row.reviewLogId
                )
              },
              combinedPacks
            );
            // Finish retirement before incoming puts so cursors cannot delete restored state.
            retireQuestionLearningState(tx, retiredIds, () => {
              try {
                writeBackup();
              } catch (error) {
                restoreError = error;
                tx.abort();
              }
            });
          } catch (error) {
            restoreError = error;
            console.warn('Backup restore rejected before writing inconsistent state.', error);
            tx.abort();
          }
        };

        function writeBackup(): void {
          if (mode === 'replace') {
            for (const storeName of USER_DATA_STORES) tx.objectStore(storeName).clear();
            writeNewContentEpoch(tx);
          }

          const attempts = tx.objectStore('attempts');
          for (const attempt of backup.attempts) attempts.put(attempt);

          const bookmarks = tx.objectStore('bookmarks');
          const importedAt = new Date().toISOString();
          for (const questionId of backup.bookmarks) bookmarks.put({ questionId, createdAt: importedAt });

          const packs = tx.objectStore('packs');
          putPacksInInstallOrder(packs, backup.importedPacks);

          const packAssets = tx.objectStore('packAssets');
          for (const asset of backup.importedPackAssets ?? []) packAssets.put(asset);

          const reviewCards = tx.objectStore('reviewCards');
          for (const card of backup.reviewCards ?? []) if (!staleCards.has(cardKey(card))) reviewCards.put(card);

          const reviewLogs = tx.objectStore('reviewLogs');
          for (const log of backup.reviewLogs ?? []) reviewLogs.put(log);
        }
      }
    );
  } catch (error) {
    throw restoreError ?? error;
  }
  if (mode === 'replace') clearBrowserStudyState();
  restoreLibraryLayout(backup.libraryLayout, mode);
}

/**
 * The shelf layout lives in browser storage, so it follows a committed restore.
 * Replace takes the backup's layout; merge keeps current folders and names and adds new ones.
 * Backups from before the layout existed leave the current layout as it is.
 */
function restoreLibraryLayout(incoming: LibraryLayout | undefined, mode: BackupImportMode): void {
  if (!incoming) return;
  const next = mode === 'replace' ? incoming : mergeLibraryLayouts(readLibraryLayout(), incoming);
  if (!writeLibraryLayout(next)) console.warn('The restored home folder layout could not be saved in this browser.');
}
