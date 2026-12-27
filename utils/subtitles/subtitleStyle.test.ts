import type { MediaStream } from "@jellyfin/sdk/lib/generated-client/models";
import type { Settings } from "../atoms/settings";
import {
  applySubtitleStyle,
  buildSubtitleStyle,
  type SubtitleStyleTarget,
} from "./subtitleStyle";

const baseSettings = {
  subtitleSize: 1,
  subtitleBackground: false,
  subtitleBackgroundOpacity: 60,
  subtitleBackgroundPadding: 8,
  subtitleFont: "System",
  subtitleColor: "#FFFFFF",
  subtitleMarginY: 25,
  subtitleAlignX: "center",
  subtitleAlignY: "bottom",
} as Settings;

describe("buildSubtitleStyle", () => {
  it("builds the unified subtitle appearance", () => {
    expect(
      buildSubtitleStyle({
        ...baseSettings,
        subtitleSize: 1.2,
        subtitleBackground: true,
        subtitleBackgroundOpacity: 50,
        subtitleBackgroundPadding: 12,
        subtitleColor: "#FF00FF",
      }),
    ).toEqual({
      scale: 1.2,
      scaleLocked: undefined,
      marginY: 25,
      alignX: "center",
      alignY: "bottom",
      color: "#FF00FF",
      font: "System",
      background: "#80000000",
      backgroundPadding: 12,
      assOverride: "force",
    });
  });

  it("accepts render-time scale, margin and lock overrides", () => {
    const style = buildSubtitleStyle(baseSettings, {
      scale: 0.75,
      marginY: 50,
      scaleLocked: true,
    });
    expect(style.scale).toBe(0.75);
    expect(style.marginY).toBe(50);
    expect(style.scaleLocked).toBe(true);
    expect(style.assOverride).toBe("no");
  });

  it("uses defaults when optional style values are missing", () => {
    expect(
      buildSubtitleStyle({
        ...baseSettings,
        subtitleMarginY: undefined,
      } as unknown as Settings).assOverride,
    ).toBe("no");
  });

  describe("with the subtitles of an MP4 as files", () => {
    const sidecar = (Codec: string, DeliveryMethod = "External") =>
      ({ Type: "Subtitle", Codec, DeliveryMethod }) as MediaStream;
    const modeFor = (MediaStreams: MediaStream[], settings = baseSettings) =>
      buildSubtitleStyle(settings, { mediaSource: { MediaStreams } })
        .assOverride;

    // Theirs is in lines of the video: 41 of 1080 came out as 41 of 288.
    it("leaves the size out that each line carries", () => {
      expect(modeFor([sidecar("mov_text")])).toBe("strip");
      expect(modeFor([sidecar("mov_text"), sidecar("subrip")])).toBe("strip");
      expect(
        modeFor([sidecar("mov_text")], { ...baseSettings, subtitleSize: 1.2 }),
      ).toBe("strip");
    });

    it("keeps the styles of every other subtitle", () => {
      expect(modeFor([sidecar("subrip")])).toBe("no");
      expect(modeFor([sidecar("mov_text", "Embed")])).toBe("no");
      expect(modeFor([sidecar("mov_text"), sidecar("ass")])).toBe("no");
    });
  });
});

describe("applySubtitleStyle", () => {
  it("applies the style in order", async () => {
    const calls: string[] = [];
    const player: SubtitleStyleTarget = {
      setSubtitleScale: async (value) => void calls.push(`scale:${value}`),
      setSubtitleMarginY: async (value) => void calls.push(`margin:${value}`),
      setSubtitleAlignX: async (value) => void calls.push(`x:${value}`),
      setSubtitleAlignY: async (value) => void calls.push(`y:${value}`),
      setSubtitleStyle: async (value) =>
        void calls.push(`style:${value.background}`),
      setSubtitleAssOverride: async (value) => void calls.push(`ass:${value}`),
    };

    await applySubtitleStyle(
      player,
      buildSubtitleStyle({ ...baseSettings, subtitleBackground: true }),
    );

    expect(calls).toEqual([
      "scale:1",
      "margin:25",
      "x:center",
      "y:bottom",
      "style:#99000000",
      "ass:force",
    ]);
  });
});
