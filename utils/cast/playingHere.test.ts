import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import type {
  AudioSession,
  createAudioSession,
} from "@/services/audio/AudioSession";
import {
  type FakeAudioOutput,
  fakeAudioOutput,
} from "@/test-utils/fakeAudioOutput";
import { musicPlayingHere } from "./playingHere";

// The app's one session, built over a fake output so a test plays its part.
jest.mock("@/services/audio/AudioSession", () => {
  const actual = jest.requireActual("@/services/audio/AudioSession");
  const { fakeAudioOutput } = jest.requireActual(
    "@/test-utils/fakeAudioOutput",
  );
  const output = fakeAudioOutput();
  const session = (actual.createAudioSession as typeof createAudioSession)({
    output,
    send: async () => {},
  });
  return { ...actual, audioSession: session, mockOutput: output };
});

const { audioSession, mockOutput } = jest.requireMock(
  "@/services/audio/AudioSession",
) as { audioSession: AudioSession; mockOutput: FakeAudioOutput };

const tracks: BaseItemDto[] = [
  { Id: "a", Name: "Bonus 1", Type: "Audio" },
  { Id: "b", Name: "Bonus 2", Type: "Audio" },
];

const reportState = (state: "playing" | "paused", playWhenReady: boolean) => {
  const snapshot = audioSession.getSnapshot();
  mockOutput.emit({
    type: "state",
    key: snapshot.entries[snapshot.index].key,
    state,
    playWhenReady,
    positionSeconds: 3,
    durationSeconds: 150,
    cause: "app",
  });
};

afterEach(async () => {
  await audioSession.stop();
});

test("names nothing before anything played", async () => {
  await expect(musicPlayingHere()).resolves.toBeNull();
});

test("names the track the session plays on the phone", async () => {
  await audioSession.playEntries("music", tracks, { index: 1, play: true });
  reportState("playing", true);
  await expect(musicPlayingHere()).resolves.toBe("Bonus 2");
});

test("names nothing for a paused track", async () => {
  await audioSession.playEntries("music", tracks, { index: 0, play: true });
  reportState("paused", false);
  await expect(musicPlayingHere()).resolves.toBeNull();
});

// The row stands for this device: what plays on the TV is not playing here.
test("names nothing while the session plays on a TV", async () => {
  await audioSession.playEntries("music", tracks, { index: 0, play: true });
  reportState("playing", true);
  const tv = fakeAudioOutput({ id: "cast", reportsItself: true });
  await audioSession.setOutput(tv);
  tv.emit({
    type: "state",
    key: audioSession.getSnapshot().entries[0].key,
    state: "playing",
    playWhenReady: true,
    positionSeconds: 3,
    durationSeconds: 150,
    cause: "app",
  });
  await expect(musicPlayingHere()).resolves.toBeNull();
});
