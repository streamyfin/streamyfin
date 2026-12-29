import {
  createNativePlayerDoubleState,
  emitNativePlayerEvent,
  type NativePlayerDoubleState,
} from "@/test-utils/nativePlayer";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  addAudioPlayerListener,
  dismissAudioPlayer,
  isAudioPlayerAvailable,
  presentAudioPlayer,
  updateAudioPlayer,
  updateAudioPlayerPosition,
} from "./AudioPlayerPresentation";
import type {
  AudioPlayerAction,
  AudioPlayerPresentConfig,
} from "./AudioPlayerPresentation.types";
import { NativePlayerNativeModule } from "./NativePlayerModule";
import { addNativePlayerListener } from "./NativePlayerPresentation";
import { addRemotePlayerListener } from "./RemotePlayerPresentation";

let mockPlayer: NativePlayerDoubleState = createNativePlayerDoubleState();
jest.mock("@/modules/mpv-player/src/NativePlayerModule", () => ({
  __esModule: true,
  // The factory runs before this file's body, so the state is read lazily.
  NativePlayerNativeModule:
    require("@/test-utils/nativePlayer").nativePlayerDoubleModule(
      () => mockPlayer,
    ),
}));

const config: AudioPlayerPresentConfig = {
  kind: "music",
  metadata: { itemId: "track", title: "Bench track", subtitle: "Bench artist" },
  playing: true,
  loading: false,
  positionSec: 10,
  durationSec: 240,
  capabilities: {
    shuffle: true,
    shuffleEnabled: true,
    repeat: true,
    favorite: true,
    queue: true,
    queueEdit: true,
    sleepTimer: true,
    speed: null,
    bookmark: false,
    bookPanel: false,
    showsPreviousNext: true,
    canGoNext: true,
  },
  shuffled: false,
  repeat: "off",
  favorite: false,
  sleepTimerLabel: null,
  sleepTimerSpoken: null,
  rate: 1,
  outputName: null,
  reconnecting: false,
  tint: null,
  ui: { strings: { shuffle: "Shuffle", play: "Play" } },
};

const unavailable = "The audio player is not available on this device";

const closed = {
  positionSec: 12,
  durationSec: 240,
  reason: "closeButton" as const,
};

const onTV = () => stubReactNative({ OS: "android", isTV: true });

beforeEach(() => {
  mockPlayer = createNativePlayerDoubleState();
  stubReactNative({ OS: "android" });
});

describe("presentAudioPlayer", () => {
  it("passes the config to native, the screen's texts with it", async () => {
    await presentAudioPlayer(config);

    expect(mockPlayer.audioPresented).toEqual([config]);
    expect(mockPlayer.audioPresented).toMatchObject([
      { ui: { strings: { shuffle: "Shuffle" } } },
    ]);
    expect(mockPlayer.presented).toEqual([]);
    expect(mockPlayer.remotePresented).toEqual([]);
    expect(isAudioPlayerAvailable()).toBe(true);
  });

  it("rejects on TV", async () => {
    onTV();

    await expect(presentAudioPlayer(config)).rejects.toThrow(unavailable);
    expect(mockPlayer.audioPresented).toEqual([]);
    expect(isAudioPlayerAvailable()).toBe(false);
  });

  it("rejects on a native module without the audio screen", async () => {
    const native = NativePlayerNativeModule as unknown as {
      presentAudioPlayer?: unknown;
    };
    const { presentAudioPlayer: shipped } = native;
    native.presentAudioPlayer = undefined;

    try {
      await expect(presentAudioPlayer(config)).rejects.toThrow(unavailable);
      expect(isAudioPlayerAvailable()).toBe(false);
    } finally {
      native.presentAudioPlayer = shipped;
    }
  });
});

describe("updateAudioPlayer", () => {
  it("passes the config and gives native's answer back", async () => {
    const paused = { ...config, playing: false };

    await expect(updateAudioPlayer(paused)).resolves.toBe(true);
    mockPlayer.audioUpdateAnswer = false;
    await expect(updateAudioPlayer(config)).resolves.toBe(false);

    expect(mockPlayer.audioUpdates).toEqual([paused, config]);
    expect(mockPlayer.audioPresented).toEqual([]);
  });

  it("answers false on TV and sends nothing", async () => {
    onTV();

    await expect(updateAudioPlayer(config)).resolves.toBe(false);
    expect(mockPlayer.audioUpdates).toEqual([]);
  });
});

describe("updateAudioPlayerPosition", () => {
  it("passes the position and the duration", async () => {
    await updateAudioPlayerPosition(12, 240);

    expect(mockPlayer.audioPositions).toEqual([[12, 240]]);
  });

  it("sends nothing on TV", async () => {
    onTV();

    await updateAudioPlayerPosition(12, 240);

    expect(mockPlayer.audioPositions).toEqual([]);
  });
});

describe("dismissAudioPlayer", () => {
  it("closes the audio screen, never whichever player is up", async () => {
    await dismissAudioPlayer();

    expect(mockPlayer.audioDismissals).toBe(1);
    expect(mockPlayer.dismissals).toBe(0);
  });

  it("sends nothing on TV", async () => {
    onTV();

    await dismissAudioPlayer();

    expect(mockPlayer.audioDismissals).toBe(0);
  });
});

describe("audio events", () => {
  it("an audio event reaches neither a local nor a remote listener", () => {
    const local = jest.fn();
    const remote = jest.fn();
    addNativePlayerListener("onDismiss", local);
    addRemotePlayerListener("onDismiss", remote);

    emitNativePlayerEvent(mockPlayer, "onDismiss", { ...closed, audio: true });

    expect(local).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
  });

  it("an audio listener only hears audio events", () => {
    const audio = jest.fn();
    addAudioPlayerListener("onDismiss", audio);

    emitNativePlayerEvent(mockPlayer, "onDismiss", closed);
    emitNativePlayerEvent(mockPlayer, "onDismiss", { ...closed, remote: true });
    emitNativePlayerEvent(mockPlayer, "onDismiss", { ...closed, audio: true });

    expect(audio.mock.calls).toEqual([[{ ...closed, audio: true }]]);
  });

  it.each<AudioPlayerAction>([
    { type: "seek", positionSec: 90 },
    { type: "skip", direction: "back" },
    { type: "listClose", list: "queue" },
    { type: "listSubmit", list: "playlists", text: "Road trip" },
  ])("a $type reaches the audio listener as it was sent", (action) => {
    const pressed = jest.fn();
    addAudioPlayerListener("onAudioPlayerAction", pressed);

    emitNativePlayerEvent(mockPlayer, "onAudioPlayerAction", {
      ...action,
      audio: true,
    });

    expect(pressed.mock.calls).toEqual([[{ ...action, audio: true }]]);
  });
});
