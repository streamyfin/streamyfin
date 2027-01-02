import {
  type BaseItemDto,
  SubtitlePlaybackMode,
} from "@jellyfin/sdk/lib/generated-client/models";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { ItemContentTV } from "@/components/ItemContent.tv";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import {
  type Settings,
  settingsAtom,
  VideoPlayer,
} from "@/utils/atoms/settings";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { tvSubtitleModalAtom } from "@/utils/atoms/tvSubtitleModal";
import { choosePlay } from "@/utils/cast/playTarget";
import { store } from "@/utils/store";
import { localSubtitleIndex } from "@/utils/subtitles/subtitleIndex";

// The same doubles as the page's perf scenario: decoding, the providers and
// the sheets are native or heavy, and none of them is under test.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => false,
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false, playlist: [] }),
}));
jest.mock("@/hooks/useTVThemeMusic", () => ({
  useTVThemeMusic: () => {},
}));
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
jest.mock("react-native-image-colors", () => ({
  getColors: async () => ({
    platform: "ios",
    detail: "#765432",
    primary: "#abcdef",
  }),
}));

// What the player is asked to play, and with which item.
const mockPlayMedia = jest.fn(async (..._args: unknown[]) => true);
jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia: () => mockPlayMedia,
}));
// What the page's own item query answers when Play asks for it.
let mockLoadFullItem: () => Promise<BaseItemDto | null> = async () => null;
jest.mock("@/hooks/useItemQuery", () => ({
  useItemQueryOptions: () => ({
    queryKey: ["item", "movie-1", "all"],
    queryFn: () => mockLoadFullItem(),
  }),
}));
jest.mock("@/hooks/useVersionItem", () => ({
  useVersionItemState: (item: BaseItemDto) => ({
    versionItem: item,
    isPending: false,
  }),
}));

let mockSavedSubtitles: { name: string; filePath: string }[] = [];
jest.mock("@/utils/subtitles/savedSubtitles", () => ({
  savedSubtitleFiles: () => mockSavedSubtitles,
}));

const movie: BaseItemDto = {
  Id: "movie-1",
  Name: "The Movie",
  Type: "Movie",
  RunTimeTicks: 100,
  UserData: { Key: "x" },
};
const movieWithSources: BaseItemDto = {
  ...movie,
  MediaSources: [{ Id: "movie-1" }],
  Chapters: [{ Name: "One", StartPositionTicks: 0 }],
};

// No choice made: the native player on this platform. The older one looks every item up itself.
const olderPlayer: Partial<Settings> = { videoPlayer: VideoPlayer.MPV };

const renderPage = async (
  itemWithSources?: BaseItemDto,
  settings: Partial<Settings> = {},
) => {
  const { Wrapper } = createPerfWrapper((store) =>
    store.set(settingsAtom, settings),
  );
  await render(
    <ItemContentTV item={movie} itemWithSources={itemWithSources} />,
    { wrapper: Wrapper },
  );
  await screen.findByText("The Movie");
};

const pressPlay = async () => {
  await act(async () => {
    await fireEvent.press(screen.getByText("common.play"));
  });
};

const playOptions = () => mockPlayMedia.mock.calls.map((call) => call[1]);

beforeEach(() => {
  mockPlayMedia.mockClear();
  mockSavedSubtitles = [];
  mockLoadFullItem = async () => movieWithSources;
});

test("hands the player the complete item once the page's full query has loaded", async () => {
  await renderPage(movieWithSources);
  await pressPlay();
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(playOptions()[0]).toMatchObject({
    item: { Id: "movie-1", MediaSources: movieWithSources.MediaSources },
    itemIsComplete: true,
  });
});

test("waits for the page's full query when Play comes first, then plays with that item", async () => {
  let arrive: (item: BaseItemDto) => void = () => {};
  mockLoadFullItem = () => new Promise((resolve) => (arrive = resolve));
  await renderPage(undefined);

  await pressPlay();
  expect(mockPlayMedia).not.toHaveBeenCalled();
  // A second press while waiting changes nothing: one play, one request.
  await pressPlay();

  await act(async () => {
    arrive(movieWithSources);
  });
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(playOptions()[0]).toMatchObject({
    item: { Chapters: movieWithSources.Chapters },
    itemIsComplete: true,
  });
});

// Android TV's default player: the wait only delayed its opening, by up to PLAY_ITEM_WAIT_LIMIT.
test("plays at once with the older player when Play comes before the item", async () => {
  const load = jest.fn(() => new Promise<BaseItemDto | null>(() => {}));
  mockLoadFullItem = load;
  await renderPage(undefined, olderPlayer);
  await pressPlay();
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(playOptions()[0]).toMatchObject({ item: movie });
  expect(load).not.toHaveBeenCalled();
});

test("plays with the older player once the page's full query has loaded", async () => {
  await renderPage(movieWithSources, olderPlayer);
  await pressPlay();
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
});

test("plays without the item when the wait fails, and leaves it to the player", async () => {
  mockLoadFullItem = async () => {
    throw new Error("offline");
  };
  await renderPage(undefined);
  await pressPlay();
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
  expect(playOptions()[0]).toEqual({ item: movie });
});

test("drops a Play that waited once a newer play choice took over", async () => {
  let arrive: (item: BaseItemDto) => void = () => {};
  mockLoadFullItem = () => new Promise((resolve) => (arrive = resolve));
  await renderPage(undefined);
  await pressPlay();
  choosePlay();
  await act(async () => {
    arrive(movieWithSources);
  });
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

test("drops a Play that waited once the page has closed", async () => {
  let arrive: (item: BaseItemDto) => void = () => {};
  mockLoadFullItem = () => new Promise((resolve) => (arrive = resolve));
  const { Wrapper } = createPerfWrapper();
  const { unmount } = await render(<ItemContentTV item={movie} />, {
    wrapper: Wrapper,
  });
  await screen.findByText("The Movie");
  await pressPlay();
  await act(async () => unmount());
  await act(async () => {
    arrive(movieWithSources);
    // Past the query's own promise hops, so a late play would have landed.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(mockPlayMedia).not.toHaveBeenCalled();
});

// A server that never answers PlaybackInfo must not leave the button dead: the player lets the newest press win.
test("a press while the player starts asks it again", async () => {
  mockPlayMedia.mockImplementationOnce(() => new Promise<boolean>(() => {}));
  await renderPage(movieWithSources);
  await pressPlay();
  await pressPlay();
  expect(mockPlayMedia).toHaveBeenCalledTimes(2);
});

const renderEpisode = async (
  ParentIndexNumber: number | null | undefined,
  IndexNumber: number | null | undefined,
) => {
  const episode: BaseItemDto = {
    Id: "episode-1",
    Type: "Episode",
    Name: "The Episode",
    SeriesName: "Example Show",
    ParentIndexNumber,
    IndexNumber,
  };
  const { Wrapper } = createPerfWrapper();
  await render(<ItemContentTV item={episode} />, { wrapper: Wrapper });
};

// An episode of a "Season Unknown" has no season number: the page read
// "S E1100 · The Episode".
test.each([
  ["both numbers", 1, 2, "S1 E2 · The Episode"],
  ["a special", 0, 2, "S0 E2 · The Episode"],
  ["no season", undefined, 1100, "E1100 · The Episode"],
  ["a null season", null, 1100, "E1100 · The Episode"],
])(
  "the page of an episode with %s names it",
  async (_name, season, episode, expected) => {
    await renderEpisode(season, episode);

    expect(await screen.findByText(expected)).toBeTruthy();
  },
);

test.each([
  ["no episode", 1, undefined],
  ["neither", undefined, undefined],
])(
  "the page of an episode with %s gives its name alone",
  async (_name, season, episode) => {
    await renderEpisode(season, episode);

    // The page's title reads "The Episode" too: look at the line under the series.
    const heading = (await screen.findByText("Example Show")).parent!;
    expect(within(heading).getByText("The Episode")).toBeTruthy();
  },
);

// The end-to-end flows press Play by its id, whatever the language.
test("Play carries a fixed id on the element that takes the focus", async () => {
  await renderPage(movieWithSources);
  const play = screen.getByTestId("tv-play-button");
  expect(play.props.focusable).toBe(true);
  await act(async () => {
    await fireEvent.press(play);
  });
  expect(mockPlayMedia).toHaveBeenCalledTimes(1);
});

// A language may put the time last: the whole sentence is the translator's, the time only a variable in it.
test("the time left is one sentence, in the order of the language", async () => {
  const translation = jest.spyOn(
    jest.requireActual("react-i18next"),
    "useTranslation",
  );
  translation.mockReturnValue({
    t: (key: string, values?: { time: string }) =>
      key === "home.sessions.time_left" ? `Reste ${values?.time}` : key,
  } as never);
  const started: BaseItemDto = {
    ...movie,
    RunTimeTicks: 90 * 60 * JELLYFIN_TICKS_PER_SECOND,
    UserData: {
      Key: "x",
      PlaybackPositionTicks: 25 * 60 * JELLYFIN_TICKS_PER_SECOND,
    },
  };
  const { Wrapper } = createPerfWrapper();
  await render(<ItemContentTV item={started} />, { wrapper: Wrapper });

  expect(await screen.findByText("Reste 1h 5m")).toBeTruthy();
  translation.mockRestore();
});

// Each version numbers its streams on its own, and flags a forced track as the
// default one, as many releases do.
const version = (
  Id: string,
  indexes: { eng: number; ger: number; forced: number; full: number },
) => ({
  Id,
  Name: Id,
  DefaultAudioStreamIndex: indexes.eng,
  DefaultSubtitleStreamIndex: indexes.forced,
  MediaStreams: [
    {
      Type: "Audio" as const,
      Index: indexes.eng,
      Language: "eng",
      IsDefault: true,
      DisplayTitle: "English audio",
    },
    {
      Type: "Audio" as const,
      Index: indexes.ger,
      Language: "ger",
      DisplayTitle: "German audio",
    },
    {
      Type: "Subtitle" as const,
      Index: indexes.forced,
      Language: "fre",
      IsForced: true,
      IsDefault: true,
      DisplayTitle: "French forced",
    },
    {
      Type: "Subtitle" as const,
      Index: indexes.full,
      Language: "fre",
      DisplayTitle: "French full",
    },
  ],
});
const twoVersions: BaseItemDto = {
  ...movieWithSources,
  MediaSources: [
    version("movie-1", { eng: 1, ger: 2, forced: 3, full: 4 }),
    version("second-cut", { eng: 5, ger: 6, forced: 7, full: 8 }),
  ],
};

describe("switching to another version of the item", () => {
  /** Picks `label` in the option sheet the button `opener` opens. */
  const pick = async (opener: string, label: string) => {
    await fireEvent.press(screen.getByText(opener));
    const sheet = store.get(tvOptionModalAtom);
    await act(async () => {
      sheet?.onSelect(
        sheet.options.find((option) => option.label === label)?.value,
      );
    });
  };
  const played = async () => {
    await pressPlay();
    return mockPlayMedia.mock.calls[0][0];
  };
  const french = { ThreeLetterISOLanguageName: "fra" };

  test("applies the subtitle mode and language, not the file's default track", async () => {
    await renderPage(twoVersions, {
      subtitleMode: SubtitlePlaybackMode.Always,
      defaultSubtitleLanguage: french,
    });
    await pick("item_card.video", "second-cut");
    expect(await played()).toMatchObject({
      mediaSourceId: "second-cut",
      subtitleIndex: 8,
    });
  });

  test("keeps subtitles off when the mode is None", async () => {
    await renderPage(twoVersions, { subtitleMode: SubtitlePlaybackMode.None });
    await pick("item_card.video", "second-cut");
    expect(await played()).toMatchObject({ subtitleIndex: -1 });
  });

  test("applies the audio language", async () => {
    await renderPage(twoVersions, {
      defaultAudioLanguage: { ThreeLetterISOLanguageName: "deu" },
    });
    await pick("item_card.video", "second-cut");
    expect(await played()).toMatchObject({ audioIndex: 6 });
  });

  test("keeps a subtitle saved on this device", async () => {
    mockSavedSubtitles = [{ name: "Saved", filePath: "file:///saved.srt" }];
    await renderPage(twoVersions);
    await fireEvent.press(screen.getByText("item_card.subtitles.label"));
    await act(async () => {
      store
        .get(tvSubtitleModalAtom)
        ?.subtitleTracks?.find((track) => track.isLocal)
        ?.setTrack();
    });
    await pick("item_card.video", "second-cut");
    expect(await played()).toMatchObject({
      mediaSourceId: "second-cut",
      subtitleIndex: localSubtitleIndex(0),
      subtitlePath: "file:///saved.srt",
    });
  });

  test("keeps subtitles turned off by hand on the version left", async () => {
    await renderPage(twoVersions);
    await fireEvent.press(screen.getByText("French forced"));
    await act(async () => {
      store.get(tvSubtitleModalAtom)?.onDisableSubtitles?.();
    });
    await pick("item_card.video", "second-cut");
    expect(await played()).toMatchObject({
      mediaSourceId: "second-cut",
      subtitleIndex: -1,
    });
  });

  // The list is fetched again after a download, before the page's own query
  // brings the item back: only that list has the new track.
  test("keeps a subtitle picked from the list fetched after its download", async () => {
    const german = (Index: number) => ({
      Type: "Subtitle" as const,
      Index,
      Language: "ger",
      DisplayTitle: "German full",
    });
    const [first, second] = twoVersions.MediaSources!;
    const withGerman = (source: typeof first, index: number) => ({
      ...source,
      MediaStreams: [...source.MediaStreams!, german(index)],
    });
    const page = {
      ...twoVersions,
      MediaSources: [first, withGerman(second, 9)],
    };
    const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;
    api.mock.onGet(/\/Items\/movie-1/).reply(200, {
      ...page,
      MediaSources: [withGerman(first, 5), withGerman(second, 9)],
    });
    await renderPage(page);
    await fireEvent.press(screen.getByText("item_card.subtitles.label"));
    await act(async () => {
      const tracks = await store
        .get(tvSubtitleModalAtom)
        ?.refreshSubtitleTracks?.();
      tracks?.find((track) => track.name.includes("German"))?.setTrack();
    });
    await pick("item_card.video", "second-cut");
    expect(await played()).toMatchObject({
      mediaSourceId: "second-cut",
      subtitleIndex: 9,
    });
  });

  test("keeps an audio track picked by hand on the version left", async () => {
    await renderPage(twoVersions);
    await pick("item_card.audio", "German audio");
    await pick("item_card.video", "second-cut");
    expect(await played()).toMatchObject({ audioIndex: 6 });
  });
});
