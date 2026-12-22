# Android device QA tooling

`ldev` turns the earlier temporary ADB/CDP scripts into repository-owned developer tooling for a
**single agent working with one phone**. It targets the debug package `com.loopdeck3.app.debug` and
the real WebView at `https://appassets.androidplatform.net/assets/loopdeck/index.html`. Chrome QA
remains a separate check.

It uses the existing TypeScript, Node.js and Playwright toolchain. ADB owns native input, activity
transitions, screenshots and Android system UI; CDP observes the debug WebView and its IndexedDB.
No application dependency or production bridge is added. Command reference, exit codes and design
notes live in [`tools/device/README.md`](../tools/device/README.md).

```
npm run device -- prepare --serial <adb serial>
npm run device -- inspect --ui --compact
npm run device -- collect before
npm run device -- finish
```

## Scope

This is not a shared-device broker. There is no lease, no cross-tool arbitration and no integration
with any other device-management system. The per-session lock file only serializes ldev invocations
that use the same session directory on this machine, and it is never stolen. Do not run other tools
against the phone while a session is active.

## Recovery and evidence

A session records the device's physical identity and the original rotation settings before any
mutation and stays DIRTY until restoration is verified. Only forwards created by that session are
removed; a foreign forward on a reused port is left alone. If an attach is interrupted before
ownership is recorded, `finish` refuses to guess and reports the matching forwards; remove them by
hand or re-run with `--accept-unowned-forward`. After a killed process, confirm it is gone, remove
its stale `session.lock`, and run `finish`.

Raw screenshots, UI XML, DOM labels, IndexedDB-derived artifacts and app logs stay in ignored
`qa-results/android`. Reviewable summaries contain capture status, counts and hashes; they do not
contain device identity or user data. Missing or incomplete state is never equivalent to an empty
database or to equality.

`ldev artifacts --apk <file> --html <LoopDeck3.html>` checks offline that an APK embeds exactly the
single-file HTML (bytes and SHA-256). It does not prove which build is installed on the phone.

## Managing the app and the phone

`ldev install`, `reset`, `setting`, `shell` and `lifecycle kill` (and the matching `ldev run` steps
`installApk`, `reset`, `setting`, `lifecycle kill`) let an agent rebuild the app's state between
reproduction attempts. They only ever target `com.loopdeck3.app.debug`; release, Clocky and every other
package are refused. The phone is a development-only device whose debug data may be erased by these
commands, but device-wide settings are restored by `finish` and device-wide operations (reboot, recovery,
fastboot, factory reset) are not available. Details, exact boundaries of the raw `shell`, APK provenance in
`summary.json` and the known Google Play Protect prompt are in
[`tools/device/README.md`](../tools/device/README.md#managing-the-app).

## Verification scope

Host tests (`tests/device*.test.ts`) use a scripted fake `adb` and fake CDP page, `fake-indexeddb`
and jsdom. They cover identity pinning and swap refusal, strict option handling before any process
starts, forward ownership and cleanup, restoration failures leaving the session DIRTY, ambiguous
sockets/pages, UI null-root retries, coordinate mapping (inset, landscape, out of range), swipe
clipping, state hashing (order, type tags, single transaction, bounds) and incomplete-state
comparison, offline compare/artifact checks, and bootstrap build safety. They do not operate a phone.
