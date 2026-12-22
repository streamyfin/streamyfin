import { act, renderHook } from "@testing-library/react-native";
import {
  TV_THEME_FADE_IN_MS,
  TV_THEME_FADE_OUT_MS,
  TV_THEME_VOLUME,
} from "@/constants/TVThemeMusic";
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
  setAudioModeAsync: async () => mockAudioModeGate,
}));

let mockNativePlayerActive = false;
let mockSegments: string[] = [];
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ isActive: mockNativePlayerActive }),
}));
jest.mock("expo-router", () => ({ useSegments: () => mockSegments }));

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

const ITEM_PAGE = ["(auth)", "(tabs)", "(home)", "items", "page"];
const PLAYER_ROUTE = ["(auth)", "player", "direct-player"];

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
  mockNativePlayerActive = false;
  mockSegments = ITEM_PAGE;
  mockThemeEnabled = true;
  mockThemes = { movie: "theme" };
});

afterEach(async () => {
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
});

// #1784: the player opens over the page, which stays mounted underneath.
describe.each([
  [
    "the native player",
    () => {
      mockNativePlayerActive = true;
    },
    () => {
      mockNativePlayerActive = false;
    },
  ],
  [
    "the Classic player",
    () => {
      mockSegments = PLAYER_ROUTE;
    },
    () => {
      mockSegments = ITEM_PAGE;
    },
  ],
])("a video opened in %s", (_name, openVideo, closeVideo) => {
  const startVideo = async (render: () => Promise<void>) => {
    openVideo();
    // The video player has taken the session by the time the page renders.
    mockSession.active = true;
    mockSession.changes = [];
    await render();
    await advance(0);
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
  };

  test("silences the theme at once", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS);

    await startVideo(page.render);
    await expectOnlyTheVideo();
  });

  test("silences a theme that is still fading in", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS / 10);

    await startVideo(page.render);
    await expectOnlyTheVideo();
  });

  test("silences a theme that is already fading out", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS);
    mockThemeEnabled = false;
    await page.render();
    await advance(TV_THEME_FADE_OUT_MS / 5);
    expect(mockPlayers[0].playing).toBe(true);

    await startVideo(page.render);
    await expectOnlyTheVideo();
  });

  test("never plays a theme that was still starting", async () => {
    let finishAudioMode = () => {};
    mockAudioModeGate = new Promise((resolve) => {
      finishAudioMode = resolve;
    });
    const page = await openPage();

    await startVideo(page.render);
    finishAudioMode();
    await advance(0);
    expect(mockPlayers[0].replace).not.toHaveBeenCalled();
    expect(mockPlayers[0].play).not.toHaveBeenCalled();
    await expectOnlyTheVideo();
  });

  test("never plays a theme the server named too late", async () => {
    mockThemes = {};
    const page = await openPage();

    await startVideo(page.render);
    mockThemes = { movie: "theme" };
    await page.render();
    await advance(TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(0);
  });

  test("brings the theme back once it is closed", async () => {
    const page = await openPage();
    await advance(TV_THEME_FADE_IN_MS);
    await startVideo(page.render);

    closeVideo();
    await page.render();
    await advance(TV_THEME_FADE_IN_MS);
    expect(mockPlayers).toHaveLength(2);
    expect(mockPlayers[1]).toMatchObject({
      playing: true,
      volume: TV_THEME_VOLUME,
    });
  });
});
