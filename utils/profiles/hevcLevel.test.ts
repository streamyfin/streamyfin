import { requireOnPlatform } from "@/test-utils/reactNative";

type NativeModuleDouble = { maxHevcLevel?: () => number | null } | null;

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

const maxHevcLevel = () =>
  (require("./codecSupport") as typeof import("./codecSupport")).maxHevcLevel();

test.each(["ios", "android"] as const)(
  "%s asks the device once and keeps its answer",
  (os) => {
    const probe = jest.fn(() => 186);
    withNative(
      () => ({ maxHevcLevel: probe }),
      () => {
        expect(maxHevcLevel()).toBe(186);
        expect(maxHevcLevel()).toBe(186);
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
      maxHevcLevel: () => {
        throw new Error("no codecs");
      },
    },
  ],
  ["a device that reports nothing", { maxHevcLevel: () => null }],
  ["a device that reports less than 5.1", { maxHevcLevel: () => 120 }],
])("claims level 5.1 with %s", (_, native) => {
  withNative(
    () => native,
    () => expect(maxHevcLevel()).toBe(153),
  );
});

test("a fallback is not cached, so a later call reaches the device", () => {
  let native: NativeModuleDouble = null;
  withNative(
    () => native,
    () => {
      expect(maxHevcLevel()).toBe(153);
      native = { maxHevcLevel: () => 183 };
      expect(maxHevcLevel()).toBe(183);
    },
  );
});

test("downloads claim the device's level too", () => {
  withNative(
    () => ({ maxHevcLevel: () => 186 }),
    () => {
      const { generateDownloadProfile } =
        require("./download") as typeof import("./download");
      const conditions = generateDownloadProfile().CodecProfiles?.flatMap(
        (p) => p.Conditions ?? [],
      );
      expect(conditions?.find((c) => c.Property === "VideoLevel")?.Value).toBe(
        "186",
      );
    },
  );
});

// Every codec probe is a native call on the JS thread: loading the profiles is
// part of the app's launch and must not make one.
test("loading the profiles does not ask the device", () => {
  const native = jest.fn(() => ({ maxHevcLevel: () => 186 }));
  withNative(native, () => {
    require("./download");
  });
  expect(native).not.toHaveBeenCalled();
});
