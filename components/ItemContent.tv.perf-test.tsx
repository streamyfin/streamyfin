import type {
  BaseItemDto,
  BaseItemPerson,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { measureRenders } from "reassure";
import { ItemContentTV } from "@/components/ItemContent.tv";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { store as tvStore } from "@/utils/store";

// Decoding is native; the element stays so its renders count.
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
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ presentFromRequest: async () => false }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false, playlist: [] }),
}));
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => false,
}));
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ isLandscape: false, orientation: 1 }),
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
// The theme track plays through expo-audio; the page only starts it.
jest.mock("@/hooks/useTVThemeMusic", () => ({
  useTVThemeMusic: () => {},
}));
// TVSyncPlayButton's sheet imports the real drax-backed queue; the double
// keeps the JS-only layout.
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
// The colors hook skips this off TV, but Jest's platform is not TV.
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
  { Id: "actor-3", Name: "Third Actor", Type: "Actor", Role: "Friend" },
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
  api.mock.onGet(/\/Items\/movie-1-cut/).reply(200, {
    Id: "movie-1-cut",
    Name: "Director's Cut",
    Type: "Movie",
    UserData: { PlayedPercentage: 0, Key: "x" },
  });
  api.mock.onGet(/\/Items\/movie-1\/Collections/).reply(200, {
    Items: [{ Id: "boxset-1", Name: "The Collection", Type: "BoxSet" }],
  });
  api.mock.onGet(/\/Items\/episode-1\/Collections/).reply(200, { Items: [] });
  api.mock.onGet(/\/Items\/movie-1\/Similar/).reply(200, {
    Items: Array.from({ length: 6 }, (_, index) => ({
      Id: `similar-${index}`,
      Name: `Similar Movie ${index}`,
      Type: "Movie",
    })),
  });
  api.mock.onGet(/\/Items\/episode-1\/Similar/).reply(200, { Items: [] });
  api.mock
    .onGet(/\/Shows\/series-1\/Episodes/)
    .reply(200, { Items: seasonEpisodes });
};

const flushQueries = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
  }
};

const focusables = () =>
  screen.container.queryAll((node) => typeof node.props.onFocus === "function");

// The option buttons draw their label next to the technical details' rows,
// which carry the same words; only the copy inside a pressable takes the
// event, and only that press opens the modal. showOptions writes to the
// imperative store, not the mounted one.
const openOptionModal = async (text: string) => {
  tvStore.set(tvOptionModalAtom, null);
  for (const label of screen.getAllByText(text)) {
    try {
      await fireEvent.press(label);
    } catch {
      continue;
    }
    if (tvStore.get(tvOptionModalAtom)) return;
  }
  throw new Error(`"${text}" did not open an option modal`);
};

beforeEach(() => {
  stubServer();
});

describe("ItemContentTV Performance", () => {
  test("moves focus across actions and rows and switches version and audio", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <ItemContentTV item={movie} itemWithSources={movieWithSources} />,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          await screen.findByText("The Movie");
          await flushQueries();

          // Walk the action row and the cast/similar rows as the remote would.
          const nodes = focusables();
          for (let index = 0; index < Math.min(nodes.length, 12); index++) {
            if (index > 0) await fireEvent(nodes[index - 1], "blur");
            await fireEvent(nodes[index], "focus");
            await act(async () => {
              jest.advanceTimersByTime(50);
            });
          }

          // Open the version selector: the modal state lands on the store,
          // and applying its onSelect is what the modal route would do back.
          await act(async () => {
            await openOptionModal("Video");
          });
          let modal = tvStore.get(tvOptionModalAtom);
          if (!modal) throw new Error("video options did not open");
          const alternate = modal.options.find((option) => !option.selected);
          if (!alternate) throw new Error("no alternate version offered");
          await act(async () => {
            modal!.onSelect(alternate.value);
          });
          await flushQueries();

          // Switch the audio track through the same path.
          await act(async () => {
            await openOptionModal("Audio");
          });
          modal = tvStore.get(tvOptionModalAtom);
          if (!modal) throw new Error("audio options did not open");
          const otherTrack = modal.options.find((option) => !option.selected);
          if (!otherTrack) throw new Error("no other audio track offered");
          await act(async () => {
            modal!.onSelect(otherTrack.value);
          });
          await flushQueries();
        },
      },
    );
  });

  test("mounts an episode with its season list and cast", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<ItemContentTV item={episode} />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        await screen.findByText("Pilot");
        await flushQueries();
        await screen.findByText("Episode 5");

        const nodes = focusables();
        for (let index = 0; index < Math.min(nodes.length, 8); index++) {
          if (index > 0) await fireEvent(nodes[index - 1], "blur");
          await fireEvent(nodes[index], "focus");
        }
      },
    });
  });
});
