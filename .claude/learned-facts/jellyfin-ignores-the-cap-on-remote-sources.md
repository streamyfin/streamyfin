# Jellyfin Ignores the Bitrate Cap on a Remote Source

**Date**: 2026-12-25
**Category**: playback
**Key files**: `utils/jellyfin/media/getStreamUrl.ts`

## Detail

A remote source (a `.strm` file, an external URL: `IsRemote`) is never held to `MaxStreamingBitrate`: `StreamBuilder.IsBitrateLimitExceeded` answers false for it, so PlaybackInfo offers direct play at any cap. The app then played the file from its own `Path` at full bitrate whatever quality was picked, Auto included.

`negotiatePlaybackInfo` asks again with `EnableDirectPlay` and `EnableDirectStream` false when an HTTP remote source comes back over the cap (or with no known bitrate) and without a `TranscodingUrl`. The transcode keeps the cap by itself (`EncodingHelper.CanStreamCopyVideo` copies the video only when its bitrate fits), so `AllowVideoStreamCopy: false` is not needed.

The second request costs start time on a `.strm` source: Jellyfin probes a `.strm` item on every PlaybackInfo (`MediaSourceManager.GetPlaybackMediaSources`), 0.4 to 2 s when measured. Library scans never probe a `.strm` file, so the first playback is where its media info is made.
