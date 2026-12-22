import { requireOnPlatform } from "@/test-utils/reactNative";
import type { VideoDecoders } from "./codecSupport";

type NativeModuleDouble = {
  videoDecoders?: () => VideoDecoders | null;
} | null;

const DEVICE_8K: VideoDecoders = {
  hevcLevel: 183,
  max8kFrameRate: { hevc: 60, av1: 60, vp9: 60 },
};

// codecSupport caches the answer and the profiles read Platform when they load,
// so each case gets a module registry of its own.
const withNative = (
  native: () => NativeModuleDouble,
  run: () => void,
  OS: "ios" | "android" = "ios",
) =>
  requireOnPlatform({ OS, isTV: false }, () => {
    jest.doMock("expo", () => ({ requireOptionalNativeModule: native }));
    run();
  });

const videoDecoders = () =>
  (
    require("./codecSupport") as typeof import("./codecSupport")
  ).videoDecoders();

test.each(["ios", "android"] as const)(
  "%s asks the device once and keeps its answer",
  (os) => {
    const probe = jest.fn(() => DEVICE_8K);
    withNative(
      () => ({ videoDecoders: probe }),
      () => {
        expect(videoDecoders()).toEqual(DEVICE_8K);
        expect(videoDecoders()).toEqual(DEVICE_8K);
      },
      os,
    );
    expect(probe).toHaveBeenCalledTimes(1);
  },
);

test.each<[string, NativeModuleDouble]>([
  ["no native module", null],
  ["an older binary without the function", {}],
  [
    "a probe that throws",
    {
      videoDecoders: () => {
        throw new Error("no codecs");
      },
    },
  ],
  ["a device that reports nothing", { videoDecoders: () => null }],
])("has no answer with %s", (_, native) => {
  withNative(
    () => native,
    () => expect(videoDecoders()).toBeNull(),
  );
});

test.each<[string, NativeModuleDouble]>([
  ["no native module", null],
  ["a device that cannot say for now", { videoDecoders: () => null }],
])("%s is not cached, so a later call reaches the device", (_, first) => {
  let native = first;
  withNative(
    () => native,
    () => {
      expect(videoDecoders()).toBeNull();
      native = { videoDecoders: () => DEVICE_8K };
      expect(videoDecoders()).toEqual(DEVICE_8K);
    },
  );
});

test("downloads follow what the device decodes too", () => {
  withNative(
    () => ({
      videoDecoders: () => ({
        hevcLevel: 186,
        max8kFrameRate: { hevc: 0, av1: 0, vp9: 0 },
      }),
    }),
    () => {
      const { generateDownloadProfile } =
        require("./download") as typeof import("./download");
      const { CodecProfiles, TranscodingProfiles } = generateDownloadProfile();
      const conditions = CodecProfiles?.flatMap((p) => p.Conditions ?? []);
      const value = (property: string) =>
        conditions?.find((c) => c.Property === property)?.Value;
      expect(value("VideoLevel")).toBe("186");
      expect(value("Width")).toBe("3840");
      expect(
        TranscodingProfiles?.find((p) => p.Type === "Video")?.Conditions,
      ).toContainEqual(expect.objectContaining({ Property: "Width" }));
    },
  );
});

// Every codec probe is a native call on the JS thread: loading the profiles is
// part of the app's launch and must not make one.
test("loading the profiles does not ask the device", () => {
  const native = jest.fn(() => ({ videoDecoders: () => DEVICE_8K }));
  withNative(native, () => {
    require("./download");
  });
  expect(native).not.toHaveBeenCalled();
});
