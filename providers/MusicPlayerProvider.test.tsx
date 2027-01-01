import { requireOnPlatform } from "@/test-utils/reactNative";

// Native: the local modules' index, which the old player's imports loaded.
jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
jest.mock("@/modules", () => ({}));
// Native too: the session provider closes the film's window through it.
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ closePictureInPicture: async () => {} }),
}));

// Until the old player was removed, a gate chose it for store builds and the
// session for development builds, which `EXPO_PUBLIC_AUDIO_SESSION=0` closed.
// The session's own behaviour is pinned in
// providers/music/SessionMusicPlayerProvider.test.tsx.

const VARIABLE = "EXPO_PUBLIC_AUDIO_SESSION";

interface Build {
  dev: boolean;
  variable: string | undefined;
}

const load = ({ dev, variable }: Build, isTV = false) => {
  const previous = { dev: __DEV__, variable: process.env[VARIABLE] };
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = dev;
  if (variable === undefined) delete process.env[VARIABLE];
  else process.env[VARIABLE] = variable;
  try {
    return requireOnPlatform({ OS: "android", isTV }, () => ({
      chosen: (
        require("./MusicPlayerProvider") as typeof import("./MusicPlayerProvider")
      ).MusicPlayerProvider,
      session: (
        require("./music/SessionMusicPlayerProvider") as typeof import("./music/SessionMusicPlayerProvider")
      ).SessionMusicPlayerProvider,
    }));
  } finally {
    (globalThis as unknown as { __DEV__: boolean }).__DEV__ = previous.dev;
    if (previous.variable === undefined) delete process.env[VARIABLE];
    else process.env[VARIABLE] = previous.variable;
  }
};

describe("MusicPlayerProvider", () => {
  test.each([
    ["a store build", { dev: false, variable: undefined }],
    [
      "a development build that once closed the gate",
      { dev: true, variable: "0" },
    ],
  ])("the phone always gets the session provider: %s", (_, build) => {
    const { chosen, session } = load(build);
    expect(chosen).toBe(session);
  });

  test("the TV gets the empty player, not the session", () => {
    const { chosen, session } = load({ dev: false, variable: undefined }, true);
    expect(chosen).not.toBe(session);
  });
});
