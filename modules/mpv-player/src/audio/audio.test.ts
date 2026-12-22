import {
  type AudioDoubleState,
  createAudioDoubleState,
  emitAudioEvent,
} from "@/test-utils/audioEngine";
import type { AudioEngineTrack } from "./Audio.types";
import {
  addAudioListener,
  audioLoad,
  audioPause,
  audioSetNext,
  audioSetSleepTimer,
  audioSnapshot,
  audioStop,
  isAudioEngineAvailable,
} from "./audio";

let mockAudio: AudioDoubleState = createAudioDoubleState();
jest.mock("@/modules/mpv-player/src/audio/AudioModule", () => ({
  __esModule: true,
  // The factory runs before this file's body, so the state is read lazily.
  AudioNative: require("@/test-utils/audioEngine").audioDoubleModule(
    () => mockAudio,
  ),
}));

const track: AudioEngineTrack = {
  id: "track-1",
  url: "https://jellyfin.example.test/Audio/track-1/universal",
  headers: { Authorization: 'MediaBrowser Token="tok-123"' },
  title: "Lever du jour",
};

beforeEach(() => {
  mockAudio = createAudioDoubleState();
});

test("is unavailable on a TV and every call resolves without the module", async () => {
  mockAudio.available = false;

  expect(isAudioEngineAvailable()).toBe(false);
  await expect(
    audioLoad(track, { startSeconds: 0, play: true, rate: 1 }),
  ).resolves.toBeUndefined();
  await expect(audioPause()).resolves.toBeUndefined();
  await expect(audioStop()).resolves.toBeUndefined();
  expect(audioSnapshot()).toBeNull();
  expect(addAudioListener("onAudioState", () => {}).remove).toBeInstanceOf(
    Function,
  );
  expect(mockAudio.calls).toEqual([]);

  // A bundle without the native module at all (web) answers the same.
  let missing: typeof import("./audio") | undefined;
  jest.isolateModules(() => {
    jest.doMock("@/modules/mpv-player/src/audio/AudioModule", () => ({
      __esModule: true,
      AudioNative: null,
    }));
    missing = require("./audio");
  });
  expect(missing?.isAudioEngineAvailable()).toBe(false);
  await expect(missing?.audioSetNext(track)).resolves.toBeUndefined();
  expect(missing?.audioSnapshot()).toBeNull();
});

test("forwards a load with its options", async () => {
  await audioLoad(track, { startSeconds: 42, play: false, rate: 1.5 });
  await audioSetNext(null);
  await audioSetSleepTimer({ durationMs: 60_000, fadeMs: 10_000 });
  await audioSetSleepTimer(null);

  expect(mockAudio.calls).toEqual([
    {
      name: "load",
      args: [track, { startSeconds: 42, play: false, rate: 1.5 }],
    },
    { name: "setNext", args: [null] },
    { name: "setSleepTimer", args: [60_000, 10_000] },
    { name: "setSleepTimer", args: [null, 0] },
  ]);
});

test("addAudioListener hands back a subscription that removes itself", () => {
  const heard: string[] = [];
  const subscription = addAudioListener("onAudioEnded", ({ trackId }) =>
    heard.push(trackId),
  );

  emitAudioEvent(mockAudio, "onAudioEnded", {
    trackId: "track-1",
    positionSeconds: 89.9,
  });
  subscription.remove();
  emitAudioEvent(mockAudio, "onAudioEnded", {
    trackId: "track-2",
    positionSeconds: 12,
  });

  expect(heard).toEqual(["track-1"]);
});
