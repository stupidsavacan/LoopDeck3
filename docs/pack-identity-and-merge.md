# Pack identity and merge semantics

LoopDeck resolves pack data in **weak-to-strong order**. The built-in pack is loaded first and imported packs are loaded after it.

## Identity contract

- `packId` is a replacement key. If the same `packId` appears more than once, the later pack is the active pack.
- `module.id` is an override key. If different active packs contain the same module ID, the later pack's module is active.
- `question.id` is a **global active-data key**. Different active `packId`s must not own the same question ID because attempts, bookmarks, review cards and review logs are keyed by question ID.
- A same-pack update may reuse its existing question IDs because it replaces that pack.
- A merge may resolve an incoming question-ID conflict inside the target pack: identical questions are reused; different questions receive a deterministic `__merge_N` suffix and the incoming module references are remapped.

The runtime resolver additionally looks up each module's questions only inside the pack that owns that active module. This is a defensive rule for legacy/corrupt data: a cross-pack ID collision cannot make a module display another pack's question.

## Metadata precedence

Presentation metadata belongs to pack/module data. Home does not keep a second built-in metadata table.

For an ID conflict, later data wins consistently:

- later pack replaces the same `packId`;
- later active pack replaces the same `module.id`;
- later pack folder metadata replaces the same `folder.id` while preserving the folder's first shelf position.

Legacy built-in source rows are normalized once into the same `FolderInfo` / `ModuleInfo` fields used by imported packs (`description`, `tags`, `subtitle`, accent fields, and folder assignment).

## Asset writes

Asset persistence always receives `pack + assets + strategy` explicitly. There is no hidden importer/merger staging state.

- `replace`: delete all stored assets for the target pack, then store the incoming set. Use for a direct pack overwrite/import.
- `upsert`: preserve unrelated stored paths and write every incoming path. If an incoming asset reuses an existing path, the incoming bytes replace the stored bytes. Use for pack/module merge updates.

Merge-preview functions only calculate a candidate pack and report. They do not stage or persist assets.

## Validation before persistence

Each imported pack is structurally validated. Merge results are validated again before they are returned for persistence. Direct imports are also checked against the active pack set so cross-pack question-ID collisions are rejected instead of becoming ambiguous runtime state.

## Home library layout

The home shelf can be rearranged without touching packs (issue #58). `LibraryLayout` (`src/core/libraryLayout.ts`, stored per device under `loopdeck3.library.layout.v1`) holds user folders (`u_` ids) that claim module IDs, an optional folder order, and display-only module names.

- `buildHomeFolders` applies the layout first: user folders take their modules, the rest stay in their pack folders, empty pack folders stay hidden, and unknown module IDs are skipped. A module is in at most one user folder.
- Dissolving a user folder returns its modules to their pack folders. Exam plans are keyed by the shown folder id; a merge may copy a source's plan to the new folder, and pack folders keep theirs for when they reappear.
- Display names reach every study screen through `withModuleTitles` on the screen catalog; the 教材 tab and anything that writes packs use the raw catalog. Search matches both names.
- Because pack, module and question IDs never change, re-importing or updating a pack keeps placement, names, history and SRS.
- History backups carry the layout. Replace restore takes it, merge restore keeps current folders and names and adds new ones, and older backups without it leave the layout alone. Cloud sync does not carry it.
