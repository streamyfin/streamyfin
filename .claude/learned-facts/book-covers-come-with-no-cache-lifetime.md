# The System's Image Cache Does Not Give a Book's Cover Back Offline

**Date**: 2026-12-23
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/NativePlayer/RemoteImageLoader.swift`, `modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/nativeplayer/ui/RemoteImageDiskCache.kt`

## Detail

Jellyfin gives an image a lifetime only when its address names its version. With a `tag` in the address the answer says `max-age=31536000`. Without one, which is how a book's cover is asked for, it says `Cache-Control: public` and nothing more, with an `Age` that can be days: the entry is stale as soon as it is stored.

`URLCache` then asks the server again each time. With no network the request fails, although the image is in the cache. It works online and for music, whose artwork carries a tag, so the gap only shows with a book, offline, after the app starts again.

`URLCache` has a second defect here: it writes the request down as it is, so the address, with any token in it, and the user's proxy headers were readable in its `Cache.db`.

The native player keeps its own images on both platforms: in the cache folder, 50 MB at most, only a real image from a plain 200, in files named by a hash of the address. On iOS its session has no `urlCache`. The lock screen (`MPVNowPlayingManager`) and the Android notification do not go through it: they still ask the server.
