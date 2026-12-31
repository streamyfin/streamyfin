import { screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { measureRenders } from "reassure";
import { DownloadProvider, useDownload } from "@/providers/DownloadProvider";
import type {
  DownloadedItem,
  DownloadsDatabase,
} from "@/providers/Downloads/types";
import { makeItems } from "@/test-utils/baseItems";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// The database keeps what it read in module state, so every run after the
// first would skip the parse that a launch pays for. Each run loads a fresh
// copy of the module, over a fresh MMKV holding the stored downloads, and
// every importer reaches that copy through this forwarder.
let mockDatabase: Record<string, unknown> = {};
jest.mock(
  "@/providers/Downloads/database",
  () => new Proxy({}, { get: (_, name: string) => mockDatabase[name] }),
);

// A launch asks for the network before it settles the downloads.
jest.mock("@react-native-community/netinfo", () =>
  jest.requireActual("@react-native-community/netinfo/jest/netinfo-mock.js"),
);

const SERIES = 20;
const SEASONS = 3;
const EPISODES_PER_SEASON = 10;

const download = (item: DownloadedItem["item"]): DownloadedItem => ({
  item,
  mediaSource: { Id: `source-${item.Id}`, MediaStreams: [] },
  videoFilePath: `file:///documents/${item.Id}.mp4`,
  videoFileSize: 1_000_000_000,
  userData: {
    subtitleStreamIndex: -1,
    audioStreamIndex: 0,
    isTranscoded: false,
  },
});

/** 20 series of 3 seasons of 10 episodes, and 100 movies: 700 downloads. */
const storedIndex = (): string => {
  const db: DownloadsDatabase = { movies: {}, series: {}, other: {} };
  for (const movie of makeItems(100, "Movie")) {
    db.movies[movie.Id!] = download({
      ...movie,
      Overview: `The overview of ${movie.Name}.`,
    });
  }
  for (let series = 0; series < SERIES; series++) {
    const seriesId = `series-${series}`;
    db.series[seriesId] = {
      seriesInfo: { Id: seriesId, Name: `Show ${series}`, Type: "Series" },
      seasons: {},
    };
    for (let season = 1; season <= SEASONS; season++) {
      const episodes: Record<number, DownloadedItem> = {};
      makeItems(
        EPISODES_PER_SEASON,
        `${seriesId}-S${season}`,
        "Episode",
      ).forEach((episode, index) => {
        episodes[index + 1] = download({
          ...episode,
          SeriesId: seriesId,
          ParentIndexNumber: season,
          IndexNumber: index + 1,
          Overview: `The overview of ${episode.Name}.`,
        });
      });
      db.series[seriesId].seasons[season] = { episodes };
    }
  }
  return JSON.stringify(db);
};

const STORED_INDEX = storedIndex();
const DOWNLOADS = 100 + SERIES * SEASONS * EPISODES_PER_SEASON;

const loadColdDatabase = () => {
  resetPerfRunState();
  jest.isolateModules(() => {
    const { storage } = jest.requireActual("@/utils/mmkv");
    storage.set("downloads.v2.json", STORED_INDEX);
    const database = jest.requireActual("@/providers/Downloads/database");
    // Only the first launch after the update carries them over: the ones after
    // it are what is measured, so that is done here, and forgotten.
    database.getAllDownloadedItems();
    jest.requireActual("@/providers/Downloads/store/store").resetStoreCache();
    mockDatabase = database;
  });
};

const DownloadCount = () => {
  const { downloadedItems } = useDownload();
  return <Text>{`${downloadedItems.length} downloads`}</Text>;
};

describe("DownloadProvider Performance", () => {
  // The provider read and parsed the whole download index inside its first
  // render, on every launch, whether or not a download was ever shown.
  test("the app launches with a large download index", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <DownloadProvider>
        <DownloadCount />
      </DownloadProvider>,
      {
        wrapper: Wrapper,
        beforeEach: loadColdDatabase,
        scenario: async () => {
          await screen.findByText(`${DOWNLOADS} downloads`);
        },
      },
    );
  });
});
