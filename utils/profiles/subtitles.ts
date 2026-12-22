/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import type { SubtitleProfile } from "@jellyfin/sdk/lib/generated-client/models";

export type SubtitleProfileTarget = "mpv" | "exoplayer" | "download" | "music";

// Image-based formats - these need to be burned in by Jellyfin (Encode method)
// because MPV cannot load them externally over HTTP
const IMAGE_BASED_FORMATS = [
  "dvdsub",
  "idx",
  "pgs",
  "pgssub",
  "teletext",
  "vobsub",
  "xsub",
] as const;

// Text-based formats - these can be loaded externally by MPV
const TEXT_BASED_FORMATS = [
  "webvtt",
  "vtt",
  "srt",
  "subrip",
  "ttml",
  "ass",
  "ssa",
  "microdvd",
  "mov_text",
  "mpl2",
  "pjs",
  "realtext",
  "scc",
  "smi",
  "stl",
  "sub",
  "subviewer",
  "text",
  "vplayer",
] as const;

// External delivery leaves out the "webvtt" alias. Jellyfin matches the profile
// against the stream's codec, and a .vtt sidecar probes as codec "webvtt", so
// offering that name wins the exact match and the server re-writes the file
// through its VttWriter rather than sending it — and that writer's non-spec
// "Region:" header costs every cue (#1892). Without the alias it falls through
// to "vtt", where requested and input format agree and the file is sent as is.
// Embed keeps the alias: it matches a container codec and converts nothing.
const TEXT_EXTERNAL_FORMATS: readonly string[] = TEXT_BASED_FORMATS.filter(
  (format) => format !== "webvtt",
);

// SubRip is read from the Matroska file itself. Without Embed the server
// extracts each track as a sidecar, which reads the whole file before the first
// byte is sent. Transcoding to HLS skips Embed, so the External entries still
// serve that case and real sidecar files.
// Not ASS: Media3 drops most of its styling and prints its vector drawings as
// text, so the server keeps burning it in.
// Not WebVTT: ffmpeg writes it as D_WEBVTT, which Media3's Matroska reader skips.
// Not MP4/MOV: the server reports QuickTime "text" tracks as mov_text, like
// tx3g, but Media3 does not expose them.
// The server still answers Embed for any text track it could convert to SubRip:
// see `withSidecarsForUnreadTracks` in getStreamUrl.ts.
const EXOPLAYER_SUBTITLE_PROFILES: SubtitleProfile[] = [
  { Format: "subrip", Method: "Embed", Container: "mkv" },
  { Format: "srt", Method: "External" },
  { Format: "vtt", Method: "External" },
  { Format: "ttml", Method: "External" },
  { Format: "pgssub", Method: "Encode" },
];

// Downloads take text subtitles as sidecar files, which the offline player
// sub-adds and can switch between; image formats have no external path and
// still get burned in ("Encode") by the server.
const DOWNLOAD_SUBTITLE_PROFILES: SubtitleProfile[] = [
  ...TEXT_EXTERNAL_FORMATS.map(
    (Format): SubtitleProfile => ({ Format, Method: "External" }),
  ),
  ...IMAGE_BASED_FORMATS.map(
    (Format): SubtitleProfile => ({ Format, Method: "Encode" }),
  ),
];

const buildMpvSubtitleProfiles = (): SubtitleProfile[] => {
  const profiles: SubtitleProfile[] = [];
  // Image-based formats: Embed or Encode (burn-in), NOT External
  for (const format of IMAGE_BASED_FORMATS) {
    profiles.push({ Format: format, Method: "Embed" });
    profiles.push({ Format: format, Method: "Encode" });
  }
  // Text-based formats: Embed for every codec MPV can render in-container,
  // External only for the names the server can hand over untouched.
  for (const format of TEXT_BASED_FORMATS) {
    profiles.push({ Format: format, Method: "Embed" });
    if (TEXT_EXTERNAL_FORMATS.includes(format)) {
      profiles.push({ Format: format, Method: "External" });
    }
  }
  return profiles;
};

export const getSubtitleProfiles = (options?: {
  target?: SubtitleProfileTarget;
}): SubtitleProfile[] => {
  const target = options?.target ?? "mpv";

  switch (target) {
    case "exoplayer":
      return [...EXOPLAYER_SUBTITLE_PROFILES];
    case "download":
      return [...DOWNLOAD_SUBTITLE_PROFILES];
    case "music":
      return [];
    default:
      return buildMpvSubtitleProfiles();
  }
};

// Export for use in player filtering
export const IMAGE_SUBTITLE_CODECS: readonly string[] = IMAGE_BASED_FORMATS;
export const TEXT_SUBTITLE_CODECS: readonly string[] = TEXT_BASED_FORMATS;
