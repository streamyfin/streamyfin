import type { TFunction } from "i18next";
import { createStore } from "jotai";
import { dismissAudioPlayer } from "@/modules/mpv-player/src/AudioPlayerPresentation";
import {
  NO_REMOTE_TARGET,
  type RemoteTarget,
} from "@/modules/mpv-player/src/cast/Cast.types";
import { audioSession } from "@/services/audio/AudioSession";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { openRemotePlayer } from "@/utils/remotePlayer/openRemotePlayer";
import { openPlayerScreen, type PlayerScreenRequest } from "./openPlayerScreen";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));
jest.mock("@/services/audio/AudioSession", () => ({
  audioSession: { getSnapshot: jest.fn() },
}));
jest.mock("@/modules/mpv-player/src/AudioPlayerPresentation", () => ({
  dismissAudioPlayer: jest.fn(),
}));
jest.mock("@/utils/remotePlayer/openRemotePlayer", () => ({
  openRemotePlayer: jest.fn(),
}));

const tv = castDoubleTarget("connected").target as RemoteTarget;
const push = jest.fn();
let store = createStore();
const isAudioOpen = () => store.get(audioPlayerOpenAtom);
const open = (request: PlayerScreenRequest) =>
  openPlayerScreen(
    {
      api: makeApi(),
      userId: "user-1",
      store,
      t: ((key: string) => key) as unknown as TFunction,
      router: { push },
    },
    request,
  );
/** The session holds `kind`, playing on the TV or kept on the phone. */
const sessionHolds = (kind: "music" | "book", onTv = false) =>
  jest.mocked(audioSession.getSnapshot).mockReturnValue({
    kind,
    output: onTv ? "cast" : "phone",
    live: onTv,
  } as ReturnType<typeof audioSession.getSnapshot>);

beforeEach(() => {
  mockCast = createCastDoubleState();
  mockCast.remoteTarget = castDoubleTarget("connected");
  store = createStore();
  sessionHolds("music");
  jest.mocked(openRemotePlayer).mockResolvedValue("known");
});

describe("a press on the bar opens what it shows", () => {
  test("music: the audio screen", async () => {
    await expect(open({ shown: "music" })).resolves.toBe("audio");

    expect(isAudioOpen()).toBe(true);
    expect(openRemotePlayer).not.toHaveBeenCalled();
  });

  test("a book: its own screen", async () => {
    await expect(open({ shown: "book" })).resolves.toBe("book");

    expect(push.mock.calls).toEqual([["/(auth)/audiobook-player"]]);
    expect(isAudioOpen()).toBe(false);
  });

  test("a film: the remote of the TV connected", async () => {
    await expect(open({ shown: "remoteVideo" })).resolves.toBe("known");

    expect(openRemotePlayer).toHaveBeenCalledWith(expect.anything(), tv);
  });

  test("a film whose TV went: nothing", async () => {
    mockCast.remoteTarget = NO_REMOTE_TARGET;

    await expect(open({ shown: "remoteVideo" })).resolves.toBe("nothing");
    expect(openRemotePlayer).not.toHaveBeenCalled();
  });
});

describe("Remote opens what the TV plays", () => {
  test("the session's music: the audio screen, without asking the server", async () => {
    sessionHolds("music", true);

    await expect(open({ tv })).resolves.toBe("audio");
    expect(isAudioOpen()).toBe(true);
    expect(openRemotePlayer).not.toHaveBeenCalled();
  });

  test("the session's book: its own screen", async () => {
    sessionHolds("book", true);

    await expect(open({ tv })).resolves.toBe("book");
    expect(push).toHaveBeenCalledTimes(1);
    expect(isAudioOpen()).toBe(false);
  });

  // The remote followed the film; the album sent to the same TV afterwards is the session's.
  test("a film, then an album on the same TV: the remote, then the audio screen", async () => {
    await expect(open({ tv })).resolves.toBe("known");
    sessionHolds("music", true);

    await expect(open({ tv })).resolves.toBe("audio");
    expect(openRemotePlayer).toHaveBeenCalledTimes(1);
  });

  // Music paused on the phone, a film on the TV: native refuses the remote until the audio screen is gone.
  test("over the audio screen, that one goes first", async () => {
    store.set(audioPlayerOpenAtom, true);
    let gone = () => {};
    jest.mocked(dismissAudioPlayer).mockReturnValue(
      new Promise((resolve) => {
        gone = resolve;
      }),
    );

    const opened = open({ tv });
    expect(isAudioOpen()).toBe(false);
    expect(dismissAudioPlayer).toHaveBeenCalledTimes(1);
    expect(openRemotePlayer).not.toHaveBeenCalled();

    gone();
    await expect(opened).resolves.toBe("known");
    expect(openRemotePlayer).toHaveBeenCalledTimes(1);
  });

  // #2721, kept as it is: the app relaunched does not pick up the album the TV still plays, and the screen opens
  // on the queue it kept, paused.
  test.each([
    ["music", true, []],
    ["book", false, [["/(auth)/audiobook-player"]]],
  ] as const)(
    "audio the session does not play, a %s kept: that one's screen",
    async (kind, audio, pushed) => {
      sessionHolds(kind);
      jest.mocked(openRemotePlayer).mockImplementation(async (deps) => {
        deps.openMusicPlayer();
        return "music";
      });

      await expect(open({ tv })).resolves.toBe("music");
      expect(isAudioOpen()).toBe(audio);
      expect(push.mock.calls).toEqual(pushed);
    },
  );

  test("a refusal is the caller's", async () => {
    const refusal = new Error("Already presented");
    jest.mocked(openRemotePlayer).mockRejectedValue(refusal);

    await expect(open({ tv })).rejects.toBe(refusal);
    expect(isAudioOpen()).toBe(false);
  });
});
