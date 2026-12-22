# Cloud sync implementation

- One shared passphrase/library, per-device revocable sessions; no account UI.
- Pack data only. packLearningState.ts retirement/SRS semantics are unaffected by sync.

## Observed persistence paths

| Trigger                 | Persistence                                              | Existing reconciliation                                           | Sync treatment                                           |
| ----------------------- | -------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------- |
| Direct ZIP/JSON replace | saveImportedPackWithAssets → savePackWithAssets(replace) | putPacksInInstallOrder(reconcile=true), changed images retire IDs | Atomic local intent                                      |
| Pack/module merge       | same upsert, final merged Pack                           | Same reconciliation; image collisions abort                       | Saved final Pack/assets snapshot                         |
| saveImportedPack        | savePackWithAssets(upsert)                               | Same reconciliation                                               | Explicit local origin                                    |
| Delete                  | deletePackAndAssets                                      | Reconcile learning before delete                                  | Atomic tombstone + job invalidation                      |
| Backup merge/replace    | importBackup → putPacksInInstallOrder                    | Existing backup relationships/retirement; replacement epoch       | No upload; restored IDs localOnly; invalidate stale jobs |
| Cloud apply             | existing savePackWithAssets(replace)                     | Identical retirement                                              | Atomic remote revision; no echo upload                   |

## Design

D1 transactional head/receipt commit, R2 staging with durable orphan/deletion journal. Last committed distinct fingerprint wins; restore always creates a revision. Retain current+9 older versions.
Shared fingerprint = normalized Pack canonical JSON + sorted referenced image byte hashes. ZIP SHA-256 is separate.
IndexedDB schema3 adds sync states, durable mutation snapshots/jobs, staged downloads/config. Per-pack generation invalidates stale in-flight operations. No learner records in transfer snapshots.
Native Android owns protected auth + ZIP transfer/staging, never learning IndexedDB. Actual Wi-Fi transport is checked separately from unmetered status.

## Android OS backup boundary

CloudCredentials stores its AES/GCM envelope in Context.getNoBackupFilesDir(); CloudFiles places transfer ZIPs, receipts and native mirror there as well. IndexedDB stores only the @android-keystore reference, not the native token. If ordinary app data is restored without that excluded file/key, CloudStore.settings returns no usable token; the login UI remains available. The foreground app retains its Pack data and pending intent, and Native never writes the learning IndexedDB.

## Signed release QA

Signing can use the existing keystore.properties or the four LOOPDECK_KEYSTORE_FILE / LOOPDECK_KEYSTORE_PASSWORD / LOOPDECK_KEY_ALIAS / LOOPDECK_KEY_PASSWORD environment variables (environment takes precedence). No signing credentials are added to the repository. syncPreview=true also isolates release builds as com.loopdeck3.app.syncpreview.release; ordinary production IDs remain unchanged. releaseQa=true selects the separate same-signed androidTest instrumentation. It requires the dedicated QA package and a bounded credential payload over a random local ADB socket, never secrets in arguments or logs.

## Public APK endpoint (2026-11-13)

Normal APK builds now take the pinned HTTPS endpoint from android/gradle.properties. Previously the GitHub release workflow omitted syncApiOrigin and Gradle defaulted to an empty value, so public APKs displayed the unconfigured-API message even though the server was online. Passphrases and tokens are never build properties. An explicit -PsyncApiOrigin override still supports isolated developer builds; -PsyncApiOrigin= disables networking for an intentional offline build.

The release workflow runs scripts/verify-android-release.mjs before publication: it requires the existing production application ID, a non-debuggable build, the approved non-empty BuildConfig origin, and that origin in the actual APK DEX. Signature and byte-identical bundled HTML checks remain. The production package/signing identity is unchanged so users can update without uninstalling or clearing learning data. Initial sharing remains opt-in; existing packs are not automatically uploaded by installing an update.
