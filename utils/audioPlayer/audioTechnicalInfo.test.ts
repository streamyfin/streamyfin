import type { MediaStream } from "@jellyfin/sdk/lib/generated-client";
import type { TFunction } from "i18next";
import type { SessionMedia } from "@/services/audio/AudioSession";
import { audioTechnicalLines } from "./audioTechnicalInfo";

const t = ((key: string) => key) as unknown as TFunction;

const media = (
  stream: Partial<MediaStream> = {},
  isTranscoding = false,
): SessionMedia => ({
  playSessionId: "session-1",
  url: "https://server.example/audio",
  isTranscoding,
  mediaSource: {
    Id: "source-1",
    Size: 80_613_376,
    MediaStreams: [
      { Type: "EmbeddedImage", Index: 0, Codec: "mjpeg" },
      {
        Type: "Audio",
        Index: 1,
        Codec: "aac",
        BitRate: 62_810,
        SampleRate: 44_100,
        ...stream,
      },
    ],
  },
});

const codec = { label: "player.technical_info.audio_codec", value: "AAC" };
const bitrate = {
  label: "player.technical_info.stream_bitrate",
  value: "62.81 Kbps",
};
const sampleRate = {
  label: "player.technical_info.sample_rate",
  value: "44.1 kHz",
};
const size = { label: "player.technical_info.size", value: "76.88 MB" };
const method = (value: string) => ({
  label: "player.technical_info.play_method",
  value,
});

describe("audioTechnicalLines", () => {
  it.each<[string, SessionMedia | undefined, unknown[]]>([
    [
      "a file played as it is",
      media(),
      [
        codec,
        bitrate,
        sampleRate,
        size,
        method("player.technical_info.direct_play"),
      ],
    ],
    [
      "a transcode",
      media({}, true),
      [codec, bitrate, sampleRate, size, method("home.downloads.transcoding")],
    ],
    [
      "a file with no bitrate, whose line is left out",
      media({ BitRate: null }),
      [codec, sampleRate, size, method("player.technical_info.direct_play")],
    ],
    ["a track the server has not described", undefined, []],
    [
      "a track with no source, a download",
      { ...media(), mediaSource: null },
      [],
    ],
  ])("describes %s", (_, played, lines) => {
    expect(audioTechnicalLines(played, t)).toEqual(lines);
  });

  // A book's file on the device: no server gave it an address.
  it("needs the file and how it plays, no more", () => {
    const { mediaSource, isTranscoding } = media();

    expect(audioTechnicalLines({ mediaSource, isTranscoding }, t)).toEqual([
      codec,
      bitrate,
      sampleRate,
      size,
      method("player.technical_info.direct_play"),
    ]);
  });
});
