import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { measureRenders } from "reassure";
import { seasonIndexAtom } from "@/components/series/SeasonPicker";
import { TVSeriesPage } from "@/components/series/TVSeriesPage";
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
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
// The player presentation is native; the page only asks whether one is up.
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => false,
}));
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ presentFromRequest: async () => false }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false, playlist: [] }),
}));
// The theme track plays through expo-audio; the page only starts it.
jest.mock("@/hooks/useTVThemeMusic", () => ({
  useTVThemeMusic: () => {},
}));

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const SEASON_COUNT = 3;
const EPISODES_PER_SEASON = 8;

const series: BaseItemDto = {
  Id: "series-1",
  Name: "Series One",
  Type: "Series",
  ProductionYear: 2022,
  Overview: "A series for the TV detail page.",
  People: [
    { Id: "person-1", Name: "Lead Actor", Type: "Actor", Role: "Protagonist" },
    { Id: "person-2", Name: "Director", Type: "Director" },
  ],
  ImageTags: { Primary: "tag-series-1" },
  BackdropImageTags: ["tag-backdrop-1"],
};

const seasons: BaseItemDto[] = Array.from(
  { length: SEASON_COUNT },
  (_, index) => ({
    Id: `season-${index + 1}`,
    Name: `Season ${index + 1}`,
    Type: "Season",
    SeriesId: series.Id,
    IndexNumber: index + 1,
  }),
);

const episodes = (season: number): BaseItemDto[] =>
  Array.from({ length: EPISODES_PER_SEASON }, (_, index) => ({
    Id: `episode-s${season}-${index}`,
    Name: `S${season} Episode ${index}`,
    Type: "Episode",
    SeriesId: series.Id,
    SeasonId: `season-${season}`,
    SeriesName: series.Name,
    ParentIndexNumber: season,
    IndexNumber: index + 1,
    RunTimeTicks: 45 * 60 * JELLYFIN_TICKS_PER_SECOND,
  }));

const allEpisodes = seasons.flatMap((season) => episodes(season.IndexNumber!));

const stubServer = () => {
  api.mock.reset();
  api.mock
    .onGet(/\/Shows\/series-1\/Seasons/)
    .reply(200, { Items: seasons, TotalRecordCount: seasons.length });
  api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply((config) => {
    const seasonId =
      new URL(config.url ?? "").searchParams.get("seasonId") ?? "season-1";
    const seasonNumber = Number(seasonId.replace("season-", ""));
    return [200, { Items: episodes(seasonNumber) }];
  });
  api.mock.onGet(/\/Items\/series-1\/Similar/).reply(200, {
    Items: Array.from({ length: 6 }, (_, index) => ({
      Id: `similar-${index}`,
      Name: `Similar Series ${index}`,
      Type: "Series",
    })),
  });
};

const focusables = () =>
  screen.container.queryAll((node) => typeof node.props.onFocus === "function");

beforeEach(() => {
  stubServer();
});

describe("TVSeriesPage Performance", () => {
  test("episode focus traversal and season switching across three seasons", async () => {
    const { Wrapper, getStore } = createPerfWrapper();

    await measureRenders(
      <TVSeriesPage item={series} allEpisodes={allEpisodes} />,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          // Season 1's episodes resolve; the page settles its focus guides.
          await screen.findByText("S1 Episode 0");

          // Walk focus down the episode row and the action row as the remote
          // would, blurring each node it leaves.
          const firstRow = focusables();
          for (let index = 0; index < Math.min(firstRow.length, 10); index++) {
            if (index > 0) await fireEvent(firstRow[index - 1], "blur");
            await fireEvent(firstRow[index], "focus");
            await act(async () => {
              jest.advanceTimersByTime(50);
            });
          }

          // The season picker's write is what the modal applies back: the
          // episodes query refetches under the new season.
          await act(async () => {
            getStore().set(seasonIndexAtom, { "series-1": 2 });
          });
          await screen.findByText("S2 Episode 0");

          for (
            let index = 0;
            index < Math.min(focusables().length, 8);
            index++
          ) {
            if (index > 0) await fireEvent(focusables()[index - 1], "blur");
            await fireEvent(focusables()[index], "focus");
          }

          await act(async () => {
            getStore().set(seasonIndexAtom, { "series-1": 3 });
          });
          await screen.findByText("S3 Episode 0");
        },
      },
    );
  });
});
