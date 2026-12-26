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
import { clearMmkv } from "@/test-utils/mmkv";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import {
  playerPanelFitsAtom,
  playerPanelPinnedAtom,
} from "@/utils/atoms/playerPanel";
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
let store = createStore();
const isAudioOpen = () => store.get(audioPlayerOpenAtom);
const open = (request: PlayerScreenRequest) =>
  openPlayerScreen(
    {
      api: makeApi(),
      userId: "user-1",
      store,
      t: ((key: string) => key) as unknown as TFunction,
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
  clearMmkv();
  mockCast = createCastDoubleState();
  mockCast.remoteTarget = castDoubleTarget("connected");
  store = createStore();
  sessionHolds("music");
  jest.mocked(openRemotePlayer).mockResolvedValue("known");
});

describe("a press on the bar opens what it shows", () => {
  test.each(["music", "book"] as const)(
    "a %s: the audio screen",
    async (shown) => {
      await expect(open({ shown })).resolves.toBe("audio");

      expect(isAudioOpen()).toBe(true);
      expect(openRemotePlayer).not.toHaveBeenCalled();
    },
  );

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
  test.each(["music", "book"] as const)(
    "the session's %s: the audio screen, without asking the server",
    async (kind) => {
      sessionHolds(kind, true);

      await expect(open({ tv })).resolves.toBe("audio");
      expect(isAudioOpen()).toBe(true);
      expect(openRemotePlayer).not.toHaveBeenCalled();
    },
  );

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
  test.each(["music", "book"] as const)(
    "audio the session does not play, a %s kept: the audio screen",
    async (kind) => {
      sessionHolds(kind);
      jest.mocked(openRemotePlayer).mockImplementation(async (deps) => {
        deps.openMusicPlayer();
        return "music";
      });

      await expect(open({ tv })).resolves.toBe("music");
      expect(isAudioOpen()).toBe(true);
    },
  );

  test("a refusal is the caller's", async () => {
    const refusal = new Error("Already presented");
    jest.mocked(openRemotePlayer).mockRejectedValue(refusal);

    await expect(open({ tv })).rejects.toBe(refusal);
    expect(isAudioOpen()).toBe(false);
  });
});

describe("a press brings a closed panel back", () => {
  test.each([
    ["the music of the bar", { shown: "music" }],
    ["the film of the bar", { shown: "remoteVideo" }],
    ["Remote", { tv }],
  ] as const)("%s, where the panel fits", async (_label, request) => {
    store.set(playerPanelFitsAtom, true);
    store.set(playerPanelPinnedAtom, false);

    await expect(open(request)).resolves.not.toBe("nothing");

    expect(store.get(playerPanelPinnedAtom)).toBe(true);
  });

  test("elsewhere, the choice made on the panel is left alone", async () => {
    store.set(playerPanelPinnedAtom, false);

    await open({ shown: "music" });

    expect(isAudioOpen()).toBe(true);
    expect(store.get(playerPanelPinnedAtom)).toBe(false);
  });
});
