# What the Lock Screen Is Told Replaces Everything It Shows, and Goes With the Loaded Track

**Date**: 2026-12-23
**Category**: native-modules
**Key files**: `services/audio/bookContent.ts`, `services/audio/AudioSession.ts`, `services/audio/phoneOutput.ts`, `modules/mpv-player/ios/MPVNowPlayingManager.swift`

## Detail

`setNowPlaying` is not a patch. The engine keeps what it is given in place of all it had for the track, so a call with a title and no artwork address removes the cover. A book sends its chapter's title as it loads: the Android notification lost its cover at once, and iOS cancelled the image still loading. Send the cover and its headers each time, at the address the track was loaded with. Both platforms keep the image they have while the address stays the same.

The engine also ties the call to the track it holds at that moment. Going to a chapter in another file, the session announces the new place before the output has loaded that file, so the title was kept for the old file and dropped with it. Nothing sent it again, since the chapter had not changed since: the lock screen was left with the file's name. A file that ends by itself does not show it, because there the engine moves on first.

The session now keeps what was last said and the queue entry it is about, and `phoneOutput` puts it in the track it loads, through the request's `nowPlaying`. A Cast receiver is not concerned: `setNowPlaying` does nothing in `castOutput`.

To see either defect, use a book of several files whose chapters are not named after the files, with a cover on the book and none in the files.
