import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { Alert, AppState } from "react-native";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  emitRemoteTarget,
  lastCastChannel,
  receiveOnChannel,
  setCastSession,
} from "@/test-utils/cast";
import { emitAppState, stubReactNative } from "@/test-utils/reactNative";
import type { resolveTrackSource } from "@/utils/audio/trackSource";
import { audioSession } from "./AudioSession";
import { watchAudioOutput } from "./outputSwitch";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
// The app's session subscribes to the engine as it is imported, so the double is made with the module.
jest.mock("@/modules/mpv-player/src/audio/AudioModule", () => {
  const engine = require("@/test-utils/audioEngine");
  const state = engine.createAudioDoubleState();
  return {
    __esModule: true,
    AudioNative: engine.audioDoubleModule(() => state),
  };
});
jest.mock("@/utils/log", () => ({
  logAndCaptureError: jest.fn(),
  writeErrorLog: jest.fn(),
  writeInfoLog: jest.fn(),
}));
jest.mock("@/utils/audio/trackSource", () => ({
  resolveTrackSource: async (
    ...[entry]: Parameters<typeof resolveTrackSource>
  ) => ({
    track: { id: entry.key, url: `https://a.example/${entry.key}`, title: "" },
    playSessionId: null,
    mediaSource: null,
    isTranscoding: false,
  }),
}));

const flush = async () => {
  for (let tick = 0; tick < 60; tick++) await Promise.resolve();
};
const setAppState = (state: string) =>
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: state,
  });

let stopWatching = () => {};
let sessions = 0;
beforeEach(async () => {
  stubReactNative({ OS: "android" });
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  sessions += 1;
  mockCast = createCastDoubleState();
  setCastSession(mockCast, `alert-session-${sessions}`);
  mockCast.remoteTarget = castDoubleTarget("connected");
  audioSession.configure({
    api: { basePath: "https://a.example", accessToken: "token-a" } as Api,
    userId: "user-a",
    serverId: "server-1",
  });
  stopWatching = watchAudioOutput(audioSession);
  await flush();
});
afterEach(async () => {
  stopWatching();
  await audioSession.stop();
  jest.restoreAllMocks();
});

/** An m4b book asked of a TV that answers it plays none, with the app in `appState` by then. */
const keptBook = async (appState: string) => {
  const parts: BaseItemDto[] = [
    { Id: "p1", Type: "AudioBook", MediaType: "Audio", Container: "m4b" },
  ];
  const asking = audioSession.playEntries("book", parts, { index: 0 });
  await flush();
  setAppState(appState);
  receiveOnChannel(mockCast, lastCastChannel(mockCast), {
    data: { features: {}, protocol: 1, version: "1a2b3c4" },
    type: "capabilities",
  });
  await asking;
  await flush();
  expect(audioSession.getSnapshot().output).toBe("phone");
};
const comeBack = async () => {
  setAppState("active");
  emitAppState("active");
  await flush();
};

/** Music asked of a TV its messages do not reach, with the app behind. */
const refusedMusic = async () => {
  const { CastNative } = jest.requireMock(
    "@/modules/mpv-player/src/cast/CastModule",
  ) as { CastNative: { sendMessage: jest.Mock } };
  const reaches = CastNative.sendMessage.getMockImplementation();
  setAppState("background");
  CastNative.sendMessage.mockImplementation(async () => {
    throw new Error("not sent");
  });
  await audioSession.playEntries("music", [{ Id: "a" }], { index: 0 });
  await flush();
  CastNative.sendMessage.mockImplementation(reaches);
  expect(audioSession.getSnapshot().live).toBe(false);
};

describe("the sentence for a queue the TV did not start", () => {
  it("waits for the app to come back", async () => {
    await refusedMusic();
    expect(Alert.alert).not.toHaveBeenCalled();
    await comeBack();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  it("is not said once the queue was closed", async () => {
    await refusedMusic();
    await audioSession.stop();
    await comeBack();
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});

describe("the sentence for a book the TV cannot play", () => {
  it("is said at once with the app in front, and once", async () => {
    await keptBook("active");
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    await comeBack();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  // Android drops an alert asked for while the activity is paused (android-alert-lost-while-paused).
  it("waits for the app to come back", async () => {
    await keptBook("background");
    expect(Alert.alert).not.toHaveBeenCalled();
    await comeBack();
    await comeBack();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  });

  it("is not said once the book was closed", async () => {
    await keptBook("background");
    await audioSession.stop();
    await comeBack();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("is not said once that TV is gone", async () => {
    await keptBook("background");
    emitRemoteTarget(mockCast, { ...mockCast.remoteTarget, state: "none" });
    await comeBack();
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
