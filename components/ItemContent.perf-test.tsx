import type {
  BaseItemDto,
  BaseItemPerson,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen, within } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { measureRenders } from "reassure";
import { ItemContent } from "@/components/ItemContent";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);
// The dropdown is SwiftUI on iOS and a sheet on Android: the double keeps the
// real option building in MediaSourceButton and lays the rows out inline, so
// a scenario can press them as a user would. The download sheet, which its own
// double draws open, has the same menus: the title tells them apart.
jest.mock("@/components/PlatformDropdown", () => {
  const React = jest.requireActual("react");
  const { Text, TouchableOpacity, View } = jest.requireActual("react-native");
  return {
    PlatformDropdown: ({
      title,
      groups,
      trigger,
    }: {
      title?: string;
      groups: {
        title?: string;
        options: { label: string; onPress?: () => void; disabled?: boolean }[];
      }[];
      trigger: React.ReactNode;
    }) =>
      React.createElement(
        View,
        { testID: `dropdown-${title}` },
        trigger,
        ...groups.flatMap((group, groupIndex) =>
          group.options.map((option, optionIndex) =>
            React.createElement(
              TouchableOpacity,
              {
                key: `${groupIndex}-${optionIndex}`,
                testID: `dropdown-option-${option.label}`,
                onPress: option.onPress,
                disabled: option.disabled,
              },
              React.createElement(Text, null, option.label),
            ),
          ),
        ),
      ),
  };
});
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
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ presentFromRequest: async () => false }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false, playlist: [] }),
}));
// The player presentation is native; the page only asks whether one is up.
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => false,
}));
// Required unconditionally off TV, but only drawn in the navigation header,
// which a spec without a navigator never renders.
jest.mock("@/components/cast/OutputButton", () => ({
  OutputButton: () => null,
}));
jest.mock("expo-haptics", () => ({
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
  NotificationFeedbackType: {
    Success: "success",
    Warning: "warning",
    Error: "error",
  },
  impactAsync: () => {},
  notificationAsync: () => {},
  selectionAsync: () => {},
}));
// SyncPlayButton's sheet imports the real drax-backed queue; the double keeps
// the JS-only layout.
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
// Color extraction is native; a fixed palette answers instead.
jest.mock("react-native-image-colors", () => ({
  getColors: async () => ({
    platform: "ios",
    detail: "#765432",
    primary: "#abcdef",
  }),
}));

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const people: BaseItemPerson[] = [
  { Id: "actor-1", Name: "Lead Actor", Type: "Actor", Role: "Hero" },
  { Id: "actor-2", Name: "Second Actor", Type: "Actor", Role: "Rival" },
  { Id: "director-1", Name: "The Director", Type: "Director" },
];

const streams = (id: string): MediaStream[] => [
  { Type: "Video", Codec: "hevc", Index: 0, DisplayTitle: `4K HEVC ${id}` },
  {
    Type: "Audio",
    Codec: "aac",
    Index: 1,
    Language: "eng",
    DisplayTitle: `English AAC ${id}`,
    IsDefault: true,
  },
  {
    Type: "Audio",
    Codec: "aac",
    Index: 2,
    Language: "deu",
    DisplayTitle: `German AAC ${id}`,
  },
  {
    Type: "Subtitle",
    Codec: "srt",
    Index: 3,
    Language: "eng",
    DisplayTitle: `English SDH ${id}`,
  },
  {
    Type: "Subtitle",
    Codec: "srt",
    Index: 4,
    Language: "deu",
    DisplayTitle: `German Forced ${id}`,
  },
];

// The primary version's id is the item's own, which is how the resolver
// tells it apart from an alternate cut.
const movie: BaseItemDto = {
  Id: "movie-1",
  Name: "The Movie",
  Type: "Movie",
  ProductionYear: 2023,
  RunTimeTicks: 120 * 60 * JELLYFIN_TICKS_PER_SECOND,
  Overview: "An overview.",
  OfficialRating: "PG-13",
  People: people,
  ImageTags: { Primary: "tag-movie-1" },
  UserData: { PlayedPercentage: 0, Key: "x" },
};

const movieWithSources: BaseItemDto = {
  ...movie,
  MediaSources: [
    {
      Id: "movie-1",
      Name: "Theatrical",
      RunTimeTicks: 120 * 60 * JELLYFIN_TICKS_PER_SECOND,
      MediaStreams: streams("theatrical"),
    },
    {
      Id: "movie-1-cut",
      Name: "Director's Cut",
      RunTimeTicks: 135 * 60 * JELLYFIN_TICKS_PER_SECOND,
      MediaStreams: streams("directors"),
    },
  ],
};

const episode: BaseItemDto = {
  Id: "episode-1",
  Name: "Pilot",
  Type: "Episode",
  SeriesId: "series-1",
  SeasonId: "season-1",
  SeriesName: "The Series",
  ParentIndexNumber: 1,
  IndexNumber: 1,
  ProductionYear: 2023,
  RunTimeTicks: 45 * 60 * JELLYFIN_TICKS_PER_SECOND,
  Overview: "The first episode.",
  People: people,
  ImageTags: { Primary: "tag-episode-1" },
  UserData: { Key: "x" },
};

const episodeWithSources: BaseItemDto = {
  ...episode,
  MediaSources: [
    {
      Id: "episode-1",
      Name: "HD",
      RunTimeTicks: 45 * 60 * JELLYFIN_TICKS_PER_SECOND,
      MediaStreams: streams("episode"),
    },
  ],
};

const seasonEpisodes: BaseItemDto[] = Array.from({ length: 8 }, (_, index) => ({
  Id: `episode-${index + 1}`,
  Name: `Episode ${index + 1}`,
  Type: "Episode",
  SeriesId: "series-1",
  SeasonId: "season-1",
  SeriesName: "The Series",
  ParentIndexNumber: 1,
  IndexNumber: index + 1,
  ImageTags: { Primary: `tag-ep-${index}` },
}));

const stubServer = () => {
  api.mock.reset();
  api.mock.onGet(/\/System\/Info\/Public/).reply(200, { Version: "12.0.0" });
  // The selected version's own resume point and played state.
  api.mock.onGet(/\/Items\/movie-1-cut/).reply(200, {
    Id: "movie-1-cut",
    Name: "Director's Cut",
    Type: "Movie",
    UserData: { PlayedPercentage: 0, Key: "x" },
  });
  api.mock.onGet(/\/Items\/movie-1\/Collections/).reply(200, {
    Items: [{ Id: "boxset-1", Name: "The Collection", Type: "BoxSet" }],
  });
  api.mock.onGet(/\/Items\/movie-1\/Similar/).reply(200, {
    Items: Array.from({ length: 6 }, (_, index) => ({
      Id: `similar-${index}`,
      Name: `Similar Movie ${index}`,
      Type: "Movie",
    })),
  });
  api.mock.onGet(/\/Items\/episode-1\/Similar/).reply(200, { Items: [] });
  api.mock.onGet(/\/Items\/episode-1\/Collections/).reply(200, { Items: [] });
  api.mock
    .onGet(/\/Shows\/series-1\/Episodes/)
    .reply(200, { Items: seasonEpisodes });
  // The people fetch (ids in the query) and the per-actor "more movies" rows.
  api.mock.onGet(/\/Items/).reply((config) => {
    if (config.url?.includes("ids=")) {
      return [
        200,
        {
          Items: [
            { Id: "movie-1", People: people },
            { Id: "episode-1", People: people },
          ],
        },
      ];
    }
    return [
      200,
      {
        Items: [{ Id: "actor-movie-1", Name: "Actor Movie", Type: "Movie" }],
      },
    ];
  });
};

const flushQueries = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
  }
};

// Presses a row of the menu beside Play. Its label alone would not do: a track's
// is also in the technical details, a version's also in the download sheet.
const pressOption = async (label: string) => {
  const menu = within(screen.getByTestId("dropdown-Media options"));
  await fireEvent.press(menu.getByTestId(`dropdown-option-${label}`));
};

beforeEach(() => {
  stubServer();
});

describe("ItemContent (mobile) Performance", () => {
  test("mounts a movie and switches media source, audio, and subtitle", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <ItemContent item={movie} itemWithSources={movieWithSources} />,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          // The page is up; people arrive once the idle callback fires.
          // Its name is in the download sheet too, which the double draws open.
          await screen.findAllByText("The Movie");
          await flushQueries();

          // Switch the media version: the version item's own UserData is
          // fetched and the technical details redraw for the new source.
          await act(async () => {
            await pressOption("Director's Cut");
          });
          await flushQueries();

          // Audio and subtitle picks re-render the rows and the details.
          await act(async () => {
            await pressOption("German AAC directors");
          });
          await act(async () => {
            await pressOption("English SDH directors");
          });
          await flushQueries();
        },
      },
    );
  });

  test("mounts an episode with its season carousel and cast sections", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <ItemContent item={episode} itemWithSources={episodeWithSources} />,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          // In the title, and on its card once the season is there.
          await screen.findAllByText("Pilot");
          await flushQueries();
          // The season carousel resolved alongside the people sections.
          await screen.findByText("Episode 5");
        },
      },
    );
  });
});
