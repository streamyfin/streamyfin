import { act, renderHook } from "@testing-library/react-native";
import {
  TV_THEME_AFTER_VIDEO_MS,
  TV_THEME_FADE_IN_MS,
  TV_THEME_FADE_OUT_MS,
  TV_THEME_FADE_STEP_MS,
  TV_THEME_VOLUME,
} from "@/constants/TVThemeMusic";
import { enterVideoSession } from "@/utils/videoSession";
import { useTVThemeMusic } from "./useTVThemeMusic";

/** Expo's own delay between the end of a player and the release of the session. */
const mockExpoDeactivationMs = 100;

/** The video player gives the session back this long after it says it closed. */
const PLAYER_TEARDOWN_MS = 600;

/** What the shared audio session went through; the video player relies on it. */
const mockSession = {
  active: false,
  changes: [] as boolean[],
  /** The theme's mode is set: it plays along with the audio of other apps. */
  mixes: false,
  stoppedOtherApps: false,
};
const mockSetSession = (active: boolean) => {
  if (active && !mockSession.mixes) mockSession.stoppedOtherApps = true;
  mockSession.active = active;
  mockSession.changes.push(active);
};

type FakePlayer = ReturnType<typeof mockCreatePlayer>;
const mockPlayers: FakePlayer[] = [];

/** expo-audio frees the session by itself, for its own players only. */
const mockDeactivateLater = () =>
  setTimeout(() => {
    if (!mockPlayers.some((player) => player.playing)) mockSetSession(false);
  }, mockExpoDeactivationMs);

/**
 * A player of expo-audio 58. One that keeps the session active gives it up when
 * it is removed or released, the others when they are paused. `remove` only
 * makes expo forget it: the native player lives until `release`, and throws at
 * any use after that.
 */
function mockCreatePlayer(keepAudioSessionActive: boolean) {
  let keepsSession = false;
  const stopKeeping = () => {
    if (keepsSession) mockDeactivateLater();
    keepsSession = false;
  };
  const use = () => {
    if (player.released) throw new Error("The shared object was released");
  };
  const player = {
    isLoaded: false,
    playing: false,
    released: false,
    loop: false,
    volume: 0,
    uri: null as string | null,
    replace: jest.fn((source: { uri: string }) => {
      use();
      player.uri = source.uri;
      player.isLoaded = true;
    }),
    play: jest.fn(() => {
      use();
      player.playing = true;
      keepsSession = keepAudioSessionActive;
      mockSetSession(true);
    }),
    pause: jest.fn(() => {
      use();
      player.playing = false;
      if (!keepAudioSessionActive) mockDeactivateLater();
    }),
    remove: jest.fn(() => {
      use();
      stopKeeping();
    }),
    release: jest.fn(() => {
      player.playing = false;
      player.released = true;
      stopKeeping();
    }),
  };
  return player;
}

/** Holds the audio mode change open, to stop a theme that is still starting. */
let mockAudioModeGate: Promise<void> | undefined;
const mockSetAudioMode = jest.fn(async () => {
  mockSession.mixes = true;
  await mockAudioModeGate;
});
/** The audio server refuses the session, as it does when another app holds it. */
let mockSessionRefused = false;

jest.mock("expo-audio", () => ({
  createAudioPlayer: (
    _source: unknown,
    options?: { keepAudioSessionActive?: boolean },
  ) => {
    const player = mockCreatePlayer(options?.keepAudioSessionActive ?? false);
    mockPlayers.push(player);
    return player;
  },
  setIsAudioActiveAsync: async (active: boolean) => {
    if (mockSessionRefused) throw new Error("Session activation failed");
    mockSetSession(active);
  },
  setAudioModeAsync: () => mockSetAudioMode(),
}));

const mockApi = {
  basePath: "https://jellyfin.test",
  accessToken: "token",
  deviceInfo: { id: "device" },
};
jest.mock("jotai", () => ({
  ...jest.requireActual("jotai"),
  useAtom: (atom: string) => [atom === "api" ? mockApi : { Id: "user" }],
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: "api",
  userAtom: "user",
}));

let mockThemeEnabled = true;
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: { tvThemeMusicEnabled: mockThemeEnabled } }),
}));

/** Theme of each item, undefined while the server has not answered. */
let mockThemes: Record<string, string | undefined> = {};
const mockThemeResults = new Map<string, { Items: { Id: string }[] }>();
jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => {
    const song = mockThemes[queryKey[1]];
    if (!song) return { data: undefined };
    // The cache hands the same object back on every render of an item.
    const key = `${queryKey[1]}:${song}`;
    if (!mockThemeResults.has(key))
      mockThemeResults.set(key, { Items: [{ Id: song }] });
    return { data: mockThemeResults.get(key) };
  },
}));

jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native");
  Object.defineProperty(actual.Platform, "isTV", { value: true });
  return actual;
});

let leaveVideo = () => {};

/** One theme plays, at full volume, and no other player is left behind. */
const expectOnlyTheme = (song: string) => {
  const last = mockPlayers.at(-1);
  expect(last).toMatchObject({ playing: true, volume: TV_THEME_VOLUME });
  expect(last?.uri).toContain(`/Audio/${song}/`);
  for (const player of mockPlayers.slice(0, -1)) {
    expect(player).toMatchObject({ playing: false, released: true });
  }
};

/** Holds the start of the next theme until the returned function is called. */
const holdStart = () => {
  let finish = () => {};
  mockAudioModeGate = new Promise((resolve) => {
    finish = resolve;
  });
  return finish;
};

const advance = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

const openPage = async (itemId = "movie") => {
  const page = await renderHook((id: string) => useTVThemeMusic(id), {
    initialProps: itemId,
  });
  await advance(0);
  return { ...page, render: () => page.rerender(itemId) };
};

// One clock for the whole file: the hook remembers when the last video closed.
beforeAll(() => {
  jest.useFakeTimers();
});
afterAll(() => {
  jest.useRealTimers();
});

beforeEach(() => {
  mockPlayers.length = 0;
  mockSession.active = false;
  mockSession.changes = [];
  mockSession.mixes = false;
  mockSession.stoppedOtherApps = false;
  mockAudioModeGate = undefined;
  mockSessionRefused = false;
  mockThemeEnabled = true;
  mockThemes = { movie: "theme" };
});

afterEach(async () => {
  await act(async () => leaveVideo());
  // The hook keeps one player for the whole app: let its teardown finish.
  await advance(TV_THEME_AFTER_VIDEO_MS + TV_THEME_FADE_OUT_MS);
});

describe("the theme of a page, on TV", () => {
  test("fades in and loops while the page is browsed", async () => {
    await openPage();
    await advance(TV_THEME_FADE_IN_MS);

    expect(mockPlayers).toHaveLength(1);
    expect(mockPlayers[0]).toMatchObject({
      playing: true,
      loop: true,
      volume: TV_THEME_VOLUME,
    });
  });

  test("leaves the audio of other apps alone", async () => {
    await openPage();
    await advance(TV_THEME_FADE_IN_MS);

    expect(mockSession.active).toBe(true);
    expect(mockSession.stoppedOtherApps).toBe(false);
  });

  // A deactivation runs on a queue of its own: a video that opens meanwhile
  // could lose the session it has just taken.
  test("fades out without giving up the audio session when it is turned off", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS);

    mockThemeEnabled = false;
    await page.render();
    await advance(TV_THEME_FADE_OUT_MS / 2);
    expect(mockPlayers[0].playing).toBe(true);

    await advance(TV_THEME_FADE_OUT_MS);
    expect(mockPlayers[0]).toMatchObject({ playing: false, released: true });
    expect(mockSession.changes).not.toContain(false);

    mockThemeEnabled = true;
    await page.render();
    await advance(TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(2);
    expect(mockPlayers[1].playing).toBe(true);
    expect(mockSession.active).toBe(true);
  });

  // Two episodes share the theme of their series, and the second one's answer
  // comes back while the theme of the first is on its way out.
  test("comes back when the next page asks for it during its fade-out", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS);

    await page.rerender("episode");
    await advance(TV_THEME_FADE_OUT_MS / 4);
    mockThemes = { movie: "theme", episode: "theme" };
    await page.rerender("episode");
    await advance(TV_THEME_FADE_OUT_MS + TV_THEME_FADE_IN_MS);

    expectOnlyTheme("theme");
  });

  // From one episode to the next in place: the page asks again for a theme
  // that has not made a sound yet.
  test("still plays when the page asks for it again while it starts", async () => {
    mockThemes = { movie: "theme", episode: "theme" };
    const finishStart = holdStart();
    const page = await openPage();

    await page.rerender("episode");
    finishStart();
    await advance(TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(1);
    expectOnlyTheme("theme");
  });

  // The page underneath stays mounted: nothing renders it again on the way back.
  test("gives way to the theme of the page underneath on the way back", async () => {
    mockThemes = { movie: "theme", similar: "other" };
    await openPage("movie");
    await advance(TV_THEME_FADE_IN_MS);
    const similar = await openPage("similar");
    await advance(TV_THEME_FADE_OUT_MS + TV_THEME_FADE_IN_MS);
    expectOnlyTheme("other");

    await similar.unmount();
    await advance(TV_THEME_FADE_OUT_MS + TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(3);
    expectOnlyTheme("theme");
  });

  test("goes on without a cut on the way back to a page that shares it", async () => {
    mockThemes = { series: "theme", episode: "theme" };
    await openPage("series");
    await advance(TV_THEME_FADE_IN_MS);
    const episode = await openPage("episode");
    await advance(TV_THEME_FADE_IN_MS);

    await episode.unmount();
    await advance(TV_THEME_FADE_OUT_MS + TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(1);
    expectOnlyTheme("theme");
  });

  // The series page stays mounted under the page of its episode.
  test("plays on the next page after a start that failed", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockThemes = { series: "theme", episode: "theme" };
    mockSessionRefused = true;
    await openPage("series");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();

    mockSessionRefused = false;
    await openPage("episode");
    await advance(TV_THEME_FADE_IN_MS);
    expectOnlyTheme("theme");
  });

  // The next page counts on the start under way and does not make its own.
  test("plays on a page that joined a start that failed", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockThemes = { series: "theme", episode: "theme" };
    let failStart = () => {};
    mockAudioModeGate = new Promise((_, reject) => {
      failStart = () => reject(new Error("Audio mode refused"));
    });
    await openPage("series");
    await openPage("episode");

    mockAudioModeGate = undefined;
    failStart();
    await advance(TV_THEME_FADE_IN_MS);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expectOnlyTheme("theme");
  });

  test("tries a start that fails only once per page", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    mockSessionRefused = true;
    await openPage();
    await advance(TV_THEME_FADE_IN_MS);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(mockPlayers).toHaveLength(1);
  });

  // The server can answer for the page underneath after the page on top.
  test("belongs to the page on top when the one underneath loads late", async () => {
    mockThemes = { similar: "other", last: "third" };
    const movie = await openPage("movie");
    await openPage("similar");
    const last = await openPage("last");
    await advance(TV_THEME_FADE_OUT_MS + TV_THEME_FADE_IN_MS);
    expectOnlyTheme("third");

    mockThemes = { ...mockThemes, movie: "theme" };
    await movie.render();
    await advance(TV_THEME_FADE_OUT_MS + TV_THEME_FADE_IN_MS);
    expectOnlyTheme("third");

    await last.unmount();
    await advance(TV_THEME_FADE_OUT_MS + TV_THEME_FADE_IN_MS);
    expectOnlyTheme("other");
  });

  test.each([
    ["the same theme", "other"],
    ["another theme", "last"],
  ])(
    "leaves one player when two pages wait for a fade-out, for %s",
    async (_, lastSong) => {
      mockThemes = { movie: "theme", series: "other", episode: lastSong };
      const page = await openPage();
      await advance(TV_THEME_FADE_IN_MS);
      await page.unmount();
      await advance(TV_THEME_FADE_OUT_MS / 4);

      await openPage("series");
      await openPage("episode");
      await advance(TV_THEME_FADE_OUT_MS + TV_THEME_FADE_IN_MS);
      expectOnlyTheme(lastSong);
    },
  );
});

// #1784 and #2255: the player opens over the page, which stays mounted
// underneath and does not render again for it.
describe("a video opened over the page", () => {
  /** The player opens its video session, then takes the audio session. */
  const startVideo = async () => {
    await act(async () => {
      leaveVideo = enterVideoSession();
    });
    mockSession.active = true;
    mockSession.changes = [];
    mockSetAudioMode.mockClear();
    await advance(TV_THEME_FADE_STEP_MS);
  };

  /** The theme is gone for good, and the video kept the audio session. */
  const expectOnlyTheVideo = async () => {
    expect(mockPlayers[0].playing).toBe(false);
    await advance(TV_THEME_FADE_IN_MS + TV_THEME_FADE_OUT_MS);
    expect(mockPlayers).toHaveLength(1);
    expect(mockSession.active).toBe(true);
    expect(mockSession.changes).not.toContain(false);
    // Released and not only paused: expo-audio resumes the players it knows
    // when an audio interruption ends or the app comes back.
    expect(mockPlayers[0]).toMatchObject({ playing: false, released: true });
    // The theme mixes with other audio; the video asked for its own mode.
    expect(mockSetAudioMode).not.toHaveBeenCalled();
  };

  test("silences the theme at once", async () => {
    await openPage();
    await advance(TV_THEME_FADE_IN_MS);

    await startVideo();
    await expectOnlyTheVideo();
  });

  test("silences a theme that is still fading in", async () => {
    await openPage();
    await advance(TV_THEME_FADE_IN_MS / 10);

    await startVideo();
    await expectOnlyTheVideo();
  });

  test("silences a theme that is already fading out", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS);
    mockThemeEnabled = false;
    await page.render();
    await advance(TV_THEME_FADE_OUT_MS / 5);
    expect(mockPlayers[0].playing).toBe(true);

    await startVideo();
    await expectOnlyTheVideo();
  });

  test("never plays a theme that was still starting", async () => {
    const finishStart = holdStart();
    await openPage();

    await startVideo();
    finishStart();
    await advance(0);
    expect(mockPlayers[0].replace).not.toHaveBeenCalled();
    expect(mockPlayers[0].play).not.toHaveBeenCalled();
    await expectOnlyTheVideo();
  });

  test("never plays a theme whose start ends as the video opens", async () => {
    const finishStart = holdStart();
    await openPage();

    await act(async () => {
      leaveVideo = enterVideoSession();
      finishStart();
    });
    await advance(TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(1);
    expect(mockPlayers[0].play).not.toHaveBeenCalled();
    expect(mockPlayers[0].released).toBe(true);
  });

  test("never plays a theme the server named too late", async () => {
    mockThemes = {};
    const page = await openPage();

    await startVideo();
    mockThemes = { movie: "theme" };
    await page.render();
    await advance(TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(0);
    expect(mockSetAudioMode).not.toHaveBeenCalled();
  });

  // The player says it closed, fades its screen out, then gives the session
  // back: what plays in it by then is cut off.
  test("brings the theme back once the player has given the session up", async () => {
    await openPage();
    await advance(TV_THEME_FADE_IN_MS);
    await startVideo();

    await act(async () => leaveVideo());
    await advance(PLAYER_TEARDOWN_MS);
    mockSetSession(false);
    for (const player of mockPlayers) player.playing = false;

    await advance(TV_THEME_AFTER_VIDEO_MS + TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(2);
    expectOnlyTheme("theme");
    expect(mockSession.active).toBe(true);
  });

  // Nothing follows the theme any more, and it still has most of its fade to go.
  test("cuts the end of a theme whose page was left", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS);
    await page.unmount();
    await advance(TV_THEME_FADE_OUT_MS / 5);
    expect(mockPlayers[0].playing).toBe(true);

    await startVideo();
    await expectOnlyTheVideo();
  });

  // The Classic player replaces its own page to move to the next episode.
  test("keeps the theme silent from one episode to the next", async () => {
    await openPage();
    await advance(TV_THEME_FADE_IN_MS);
    await startVideo();

    await act(async () => {
      leaveVideo();
      leaveVideo = enterVideoSession();
    });
    await expectOnlyTheVideo();
  });
});
