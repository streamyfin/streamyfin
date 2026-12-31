# tvOS MMKV Lives in Purgeable Caches

**Date**: 2026-11-23
**Category**: tv
**Key files**: `utils/mmkv.ts`, `utils/durableStorage.ts`, `constants/DurableStorage.ts`

## Detail

tvOS gives apps no permanent Documents directory, so react-native-mmkv
(`ios/HybridMMKVPlatformContext.swift`) puts its file in `Library/Caches/mmkv`
there, and in Documents on iOS. tvOS empties Library/Caches whenever it needs
space, usually while the app is not running, and most often on a nearly full
Apple TV. Everything `createMMKV()` holds can be gone on the next launch.

The Keychain survives, so `utils/durableStorage.ts` mirrors the keys in
`DURABLE_STORAGE_KEYS` to it on tvOS and restores whichever are missing when
the store is created. A new MMKV key the app cannot rebuild (a server, an
account, a user choice) must be added to that list, or it will be lost on tvOS.
Strings are mirrored, and numbers for the keys in `DURABLE_STORAGE_NUMBER_KEYS`.
A write through `useMMKVString` goes through another instance and is not.

The Keychain also survives deleting the app, so an empty store alone does not
tell a purge from a reinstall. A list in UserDefaults does
(`DURABLE_STORAGE_OUTDATED_KEY`, through React Native's `Settings`): it
survives a purge and goes with the app. It names the keys whose copy is not up
to date, because the Keychain refused the write; such a copy is never restored,
and the next launch or write brings it up to date. `Settings.set` reaches
UserDefaults asynchronously, so an app killed right after loses it: the list is
written to MMKV as well, first and synchronously, and a key in either list is
out of date. No list in either means a first launch: every copy is an earlier
install's, so all of them are out of date. Only names go there, never a value:
`settings` holds API keys, and UserDefaults is not encrypted.

A removed key's copy is blanked, not deleted, so that copies stay in the order
of the writes; a blank copy reads as none. It is blanked before the value
leaves the store, so an app killed in between does not restore it. A restored session gets a last
activity of 0, so an inactivity timeout signs it out.

The wrapper replaces `set` and `remove` with `Object.defineProperty` on the
instance: they are read-only on the store's Nitro prototype
(`HybridObjectPrototype.cpp`), so plain assignment throws. The MMKV double in
`test-utils/` is a plain object and would not show it.

## Symptom pattern

The Apple TV app opens on the server setup screen as if just installed, saved
servers and most settings gone, after the system terminated it during a long
standby. A force-quit or a reboot does not reproduce it
(streamyfin/streamyfin#2390).
