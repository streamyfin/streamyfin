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
    // A converted stream is held to 4K.
    ["auto", k8, true, "copy"],
    // No size known.
    ["auto", {}, false, "copy"],
    ["auto", { width: null, height: null }, false, "copy"],
    // A setting never saved is the default: Copy until it is measured.
    [undefined, k8, false, "copy"],
    ["copy", k8, false, "copy"],
    ["direct", uhd, false, "direct"],
  ] as const)(
    "%s, %j, converted %s: %s",
    (mode, size, transcoding, expected) => {
      expect(resolveMpvHwdec(mode, { ...size, transcoding })).toBe(expected);
    },
  );

  test("reads the size of the video stream, and copies when there is none", () => {
    const source = {
      MediaStreams: [
        { Type: "Audio" },
        { Type: "Video", Width: 7680, Height: 4320 },
      ],
    } as MediaSourceInfo;
    expect(mpvHwdecFor("auto", source, false)).toBe("direct");
    expect(mpvHwdecFor("auto", source, true)).toBe("copy");
    expect(mpvHwdecFor("auto", { MediaStreams: [] }, false)).toBe("copy");
    expect(mpvHwdecFor("auto", null, false)).toBe("copy");
  });
});
