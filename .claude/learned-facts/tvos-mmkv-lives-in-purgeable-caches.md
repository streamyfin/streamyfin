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
tell a purge from a reinstall. A mark in UserDefaults does
(`DURABLE_STORAGE_INSTALLED_KEY`, through React Native's `Settings`): it
survives a purge and goes with the app. Without the mark the copies are an
earlier install's and are forgotten. Never store a value there: `settings`
holds API keys, and UserDefaults is not encrypted.

A removed key's copy is blanked, not deleted, so that copies stay in the order
of the writes; a blank copy reads as none. A restored session gets a last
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
