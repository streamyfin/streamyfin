import { act, fireEvent, screen } from "@testing-library/react-native";
import { createStore } from "jotai";
import { measureRenders } from "reassure";
import TVSubtitleModalPage from "@/app/(auth)/tv-subtitle-modal";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { tvSubtitleModalAtom } from "@/utils/atoms/tvSubtitleModal";

// Downloads write through expo-file-system; the fake disk keeps the result.
jest.mock(
  "expo-file-system",
  () => jest.requireActual("@/test-utils/fileSystem").fileSystemModule,
);

const SUBTITLES = (language: string) =>
  Array.from({ length: 12 }, (_, index) => ({
    Id: `sub-${language}-${index}`,
    Name: `Subs ${language} ${index}`,
    ProviderName: "OpenSubtitles",
    Format: "srt",
    ThreeLetterISOLanguageName: language,
    CommunityRating: 4,
    DownloadCount: 100 + index,
  }));

const api = createStore().get(apiAtom) as ReturnType<typeof makeApi>;
api.mock
  .onGet(/RemoteSearch\/Subtitles\/(\w+)/)
  .reply((config) => [200, SUBTITLES(config.url?.split("/").pop() ?? "eng")]);

const TRACKS = [
  { name: "English SRT", index: 0, setTrack: jest.fn() },
  { name: "Spanish SRT", index: 1, setTrack: jest.fn() },
  { name: "Forced signs", index: 2, setTrack: jest.fn() },
];

const MODAL_STATE = {
  item: { Id: "item-1", Name: "The Movie", Type: "Movie" as const },
  mediaSourceId: "source-1",
  subtitleTracks: TRACKS,
  currentSubtitleIndex: 0,
  subtitleDelay: 0,
  onSubtitleDelayChange: jest.fn(),
  onDisableSubtitles: jest.fn(),
  deferApplyUntilDismissed: false,
};

const flushTimers = async (ms = 50, times = 6) => {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  }
};

describe("TVSubtitleModal Performance", () => {
  test("track cards, remote subtitle results, and language switching", async () => {
    // The route reads its params off the Provider's store, as the hook that
    // pushes it leaves them; seed runs as each run's store is made.
    const { Wrapper } = createPerfWrapper((store) => {
      store.set(tvSubtitleModalAtom, { ...MODAL_STATE });
    });

    await measureRenders(<TVSubtitleModalPage />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        // The cards mount once the sheet's content delay lands.
        await screen.findByText("Subtitle");
        await flushTimers(150);
        await screen.findByText("English SRT");

        // The download tab fires the eng search as it opens.
        await act(async () => {
          await fireEvent.press(screen.getByText("Download"));
        });
        await screen.findByText("Subs eng 0");
        await flushTimers();

        // Another language re-searches with it.
        await act(async () => {
          await fireEvent.press(screen.getByText("Spanish"));
        });
        await screen.findByText("Subs spa 0");
        await flushTimers();

        // Back to the track list; picking a track applies it and closes.
        await act(async () => {
          await fireEvent.press(screen.getByText("Tracks"));
        });
        await flushTimers(150);
        await act(async () => {
          await fireEvent.press(screen.getByText("Spanish SRT"));
        });
      },
    });
  });
});
