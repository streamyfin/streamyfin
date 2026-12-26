import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { mpvHwdecFor, resolveMpvHwdec } from "./mpvHwdec";

describe("how an Android phone hands frames to the screen", () => {
  const uhd = { width: 3840, height: 2160 };
  const dci = { width: 4096, height: 2160 };
  const k8 = { width: 7680, height: 4320 };
  const portrait8k = { width: 4320, height: 7680 };

  test.each([
    ["auto", uhd, false, "copy"],
    ["auto", dci, false, "copy"],
    ["auto", k8, false, "direct"],
    ["auto", portrait8k, false, "direct"],
    ["auto", k8, true, "copy"],
    // No size known.
    ["auto", {}, false, "copy"],
    ["auto", { width: null, height: null }, false, "copy"],
    // A setting never saved is the default: Copy until it is measured.
    [undefined, k8, false, "copy"],
    ["copy", k8, false, "copy"],
    ["direct", uhd, false, "direct"],
  ] as const)("%s, %j, held to 4K %s: %s", (mode, size, heldTo4k, expected) => {
    expect(resolveMpvHwdec(mode, { ...size, heldTo4k })).toBe(expected);
  });

  test("reads the size of the video stream, and copies when there is none", () => {
    const source = {
      MediaStreams: [
        { Type: "Audio" },
        { Type: "Video", Width: 7680, Height: 4320 },
      ],
    } as MediaSourceInfo;
    expect(mpvHwdecFor("auto", source, false)).toBe("direct");
    expect(mpvHwdecFor("auto", { MediaStreams: [] }, false)).toBe("copy");
    expect(mpvHwdecFor("auto", null, false)).toBe("copy");
  });

  // Addresses as 10.11, 12.4 and 13 answer them for an 8K file.
  test.each([
    [
      "the picture is converted",
      "MaxWidth=3840&MaxHeight=3840&TranscodeReasons=VideoResolutionNotSupported",
      "copy",
    ],
    [
      "the bitrate is over the cap",
      "MaxWidth=3840&MaxHeight=3840&TranscodeReasons=ContainerBitrateExceedsLimit",
      "copy",
    ],
    [
      "only the sound is converted, the picture still 8K",
      "TranscodeReasons=AudioCodecNotSupported",
      "direct",
    ],
  ] as const)("Automatic, when %s", (_, query, expected) => {
    const source = {
      TranscodingUrl: `/videos/1/master.m3u8?MediaSourceId=1&${query}`,
      MediaStreams: [{ Type: "Video", Width: 7680, Height: 4320 }],
    } as MediaSourceInfo;
    expect(mpvHwdecFor("auto", source, true)).toBe(expected);
  });

  // A converted download says so, not always how.
  test("copies a converted picture whose address is not known", () => {
    const source = {
      MediaStreams: [{ Type: "Video", Width: 7680, Height: 4320 }],
    } as MediaSourceInfo;
    expect(mpvHwdecFor("auto", source, true)).toBe("copy");
  });
});
