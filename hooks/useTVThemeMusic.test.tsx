import { act, renderHook } from "@testing-library/react-native";
import {
  TV_THEME_FADE_IN_MS,
  TV_THEME_FADE_OUT_MS,
  TV_THEME_FADE_STEP_MS,
  TV_THEME_VOLUME,
} from "@/constants/TVThemeMusic";
import { enterVideoSession } from "@/utils/videoSession";
import { useTVThemeMusic } from "./useTVThemeMusic";

/** Expo's own delay between a pause and the release of the shared session. */
const mockExpoDeactivationMs = 100;

/** What the shared audio session went through; the video player relies on it. */
const mockSession = { active: false, changes: [] as boolean[] };
const mockSetSession = (active: boolean) => {
  mockSession.active = active;
  mockSession.changes.push(active);
};

type FakePlayer = ReturnType<typeof mockCreatePlayer>;
const mockPlayers: FakePlayer[] = [];

function mockCreatePlayer(keepAudioSessionActive: boolean) {
  const player = {
    isLoaded: true,
    playing: false,
    removed: false,
    loop: false,
    volume: 0,
    uri: null as string | null,
    replace: jest.fn((source: { uri: string }) => {
      player.uri = source.uri;
    }),
    play: jest.fn(() => {
      player.playing = true;
      mockSetSession(true);
    }),
    pause: jest.fn(() => {
      player.playing = false;
      if (keepAudioSessionActive) return;
      setTimeout(() => mockSetSession(false), mockExpoDeactivationMs);
    }),
    remove: jest.fn(() => {
      player.removed = true;
    }),
  };
  return player;
}

/** Holds the audio mode change open, to stop a theme that is still starting. */
let mockAudioModeGate: Promise<void> | undefined;
const mockSetAudioMode = jest.fn(async () => mockAudioModeGate);

jest.mock("expo-audio", () => ({
  createAudioPlayer: (
    _source: unknown,
    options?: { keepAudioSessionActive?: boolean },
  ) => {
    const player = mockCreatePlayer(options?.keepAudioSessionActive ?? false);
    mockPlayers.push(player);
    return player;
  },
  setIsAudioActiveAsync: async (active: boolean) => mockSetSession(active),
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
    // The cache hands the same object back on every render.
    if (!mockThemeResults.has(song))
      mockThemeResults.set(song, { Items: [{ Id: song }] });
    return { data: mockThemeResults.get(song) };
  },
}));

jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native");
  Object.defineProperty(actual.Platform, "isTV", { value: true });
  return actual;
});

let leaveVideo = () => {};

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

beforeEach(() => {
  jest.useFakeTimers();
  mockPlayers.length = 0;
  mockSession.active = false;
  mockSession.changes = [];
  mockAudioModeGate = undefined;
  mockSetAudioMode.mockClear();
  mockThemeEnabled = true;
  mockThemes = { movie: "theme" };
});

afterEach(async () => {
  await act(async () => leaveVideo());
  // The hook keeps one player for the whole app: let its teardown finish.
  await advance(TV_THEME_FADE_OUT_MS * 2);
  jest.useRealTimers();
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

  test("fades out and frees the audio session when it is turned off", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS);

    mockThemeEnabled = false;
    await page.render();
    await advance(TV_THEME_FADE_OUT_MS / 2);
    expect(mockPlayers[0].playing).toBe(true);

    await advance(TV_THEME_FADE_OUT_MS);
    expect(mockPlayers[0]).toMatchObject({ playing: false, removed: true });
    expect(mockSession.active).toBe(false);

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

    expect(mockPlayers.at(-1)).toMatchObject({
      playing: true,
      volume: TV_THEME_VOLUME,
    });
    expect(mockPlayers.filter((player) => player.playing)).toHaveLength(1);
  });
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
    // Removed and not only paused: expo-audio resumes the players it knows
    // when an audio interruption ends or the app comes back.
    expect(mockPlayers[0]).toMatchObject({ playing: false, removed: true });
    expect(mockSession.active).toBe(true);
    expect(mockSession.changes).not.toContain(false);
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
    let finishAudioMode = () => {};
    mockAudioModeGate = new Promise((resolve) => {
      finishAudioMode = resolve;
    });
    await openPage();

    await startVideo();
    finishAudioMode();
    await advance(0);
    expect(mockPlayers[0].replace).not.toHaveBeenCalled();
    expect(mockPlayers[0].play).not.toHaveBeenCalled();
    await expectOnlyTheVideo();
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

  test("brings the theme back once it is closed", async () => {
    await openPage();
    await advance(TV_THEME_FADE_IN_MS);
    await startVideo();

    await act(async () => leaveVideo());
    await advance(TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(2);
    expect(mockPlayers[1]).toMatchObject({
      playing: true,
      volume: TV_THEME_VOLUME,
    });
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
