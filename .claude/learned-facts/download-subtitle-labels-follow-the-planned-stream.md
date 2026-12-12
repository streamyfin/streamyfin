# A Download's Subtitle Labels Follow the Stream the Server Planned

**Date**: 2026-12-13
**Category**: downloads
**Key files**: `utils/profiles/subtitles.ts`, `utils/profiles/download.ts`, `utils/jellyfin/media/getStreamUrl.ts`, `providers/Downloads/database.ts`, `utils/subtitles/trackMenu.ts`

## Detail

PlaybackInfo labels every subtitle stream (`DeliveryMethod`) for the stream the server plans under the device profile, even when the user's policy then takes transcoding away and the answer carries no `TranscodingUrl` and `SupportsDirectPlay: false`. A transcode keeps no subtitle stream in the file: `EncodingHelper.GetMapArgs` maps the video, one audio track, and at most the one subtitle delivered as `Embed`; an `Encode` subtitle is drawn into the picture. `/Items/{id}/Download` hands over the original file byte for byte, every embedded subtitle in it.

The download profile used to claim the player could only get an image subtitle burned in. That was true of the 2024 downloads, always transcoded to mp4, which cannot hold one, and harmless while original-file downloads were negotiated with the playback profile (#859). After #1889 merged the two negotiations into one with the download profile, every embedded PGS track of an original file was stored as `Encode`, the offline player never selected it, and picking one at full quality made the server transcode the whole video to burn it in.

The download profile now states the offline mpv player's real capabilities: it reuses the playback rules. Jellyfin then keeps subtitles in an original file (`Embed`; it skips `Embed` for an mp4 transcode) and, in a transcode, sends text as files and burns in the picked image subtitle. `getDownloadUrl` describes the original file it downloads when the negotiation offered no transcode, and `getDownloadsDatabase` relabels records stored before that.

Adding `Embed` for the image formats alone is not enough: Jellyfin treats any non-ASS text stream as convertible to any `Embed` format, so subrip then came back `Embed` while ass stayed `External`.

PGS cannot come as a file on iOS. Jellyfin serves PGS `External` as a raw .sup, and the FFmpeg inside the app's mpv (`streamyfin/MPVKit` 0.41.0-av5, linked statically) has no `sup` demuxer: mpv logs "Can not open external file" and the track never appears. It has the `pgssub` decoder, so PGS inside a Matroska file plays. A .sup kept next to the source on the server stays `Encode` in a download until the player can read one.
