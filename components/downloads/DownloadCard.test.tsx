import "@/augmentations";
import { act, render, screen } from "@testing-library/react-native";
import {
  DOWNLOAD_SPEED_MIN_ELAPSED_MS,
  DOWNLOAD_STALL_AFTER_MS,
} from "@/constants/Downloads";
import { addSpeedDataPoint } from "@/providers/Downloads/hooks/useDownloadSpeedCalculator";
import type { JobStatus } from "@/providers/Downloads/types";
import { englishText } from "@/test-utils/englishCatalogue";
import { DownloadCard } from "./DownloadCard";

jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({ cancelDownload: jest.fn() }),
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/hooks/useNetworkAwareQueryClient", () => ({
  useNetworkAwareQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

const job = (overrides: Partial<JobStatus> = {}) =>
  ({
    id: "item",
    status: "downloading",
    progress: 86,
    bytesDownloaded: 355 * 1024 * 1024,
    estimatedTotalSizeBytes: 411 * 1024 * 1024,
    speed: 4 * 1024 * 1024,
    lastProgressUpdateTime: new Date(),
    item: { Id: "item", Name: "Episode 5", Type: "Episode" },
    maxBitrate: { key: "Max", value: undefined },
    ...overrides,
  }) as JobStatus;

describe("DownloadCard", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("shows the speed while progress arrives", async () => {
    await render(<DownloadCard process={job()} />);

    expect(screen.getByText("4.00 MB/s")).toBeTruthy();
    expect(screen.queryByText("home.downloads.stalled")).toBeNull();
  });

  it("swaps the frozen speed for a stalled label once progress stops", async () => {
    await render(<DownloadCard process={job()} />);

    await act(async () => {
      jest.advanceTimersByTime(DOWNLOAD_STALL_AFTER_MS);
    });

    expect(screen.getByText("home.downloads.stalled")).toBeTruthy();
    expect(screen.queryByText("4.00 MB/s")).toBeNull();
  });

  // Native tries again by itself: the card goes back in line with what was measured before.
  it("shows no speed nor time left while the title waits for its next try", async () => {
    const measured = job({ id: "waits", bytesDownloaded: 355 * 1024 * 1024 });
    addSpeedDataPoint("waits", 0);
    jest.advanceTimersByTime(DOWNLOAD_SPEED_MIN_ELAPSED_MS);
    addSpeedDataPoint("waits", 355 * 1024 * 1024);
    const { rerender } = await render(<DownloadCard process={measured} />);
    expect(screen.getByText("4.00 MB/s")).toBeTruthy();
    expect(screen.getByText("home.downloads.eta")).toBeTruthy();

    await rerender(
      <DownloadCard process={{ ...measured, status: "queued" }} />,
    );

    expect(screen.queryByText("4.00 MB/s")).toBeNull();
    expect(screen.queryByText("home.downloads.eta")).toBeNull();
    expect(screen.getByText("86%")).toBeTruthy();
  });

  // A bare 0 from `speed && ...` is text outside <Text>, which React Native refuses to render.
  it("renders a speed of zero without a stray value", async () => {
    await render(<DownloadCard process={job({ speed: 0 })} />);

    expect(screen.queryByText("0.00 MB/s")).toBeNull();
    expect(screen.getByText("86%")).toBeTruthy();
  });

  // The card wrote the server's own word, in English whatever the app's language.
  it.each([
    ["Movie", "common.movie", "Movie"],
    ["Episode", "common.episode", "Episode"],
    // No key of its own: every download of this list is a video.
    ["MusicVideo", "common.video", "Video"],
    [undefined, "common.video", "Video"],
  ] as const)("names a download of type %s", async (Type, key, english) => {
    const item = { Id: "item", Name: "Big Buck Bunny", Type };
    await render(<DownloadCard process={job({ item })} />);

    expect(screen.getByText(key)).toBeTruthy();
    expect(englishText(key)).toBe(english);
  });

  // It counted in 1024s, and guessed the size of a file the server had given.
  it.each([
    ["the original", {}, "/ 9 GB"],
    [
      "a lower quality",
      { maxBitrate: { key: "4 Mbps", value: 4_000_000 }, isTranscoding: true },
      "/ item_card.download.about_size",
    ],
  ])(
    "shows the size of %s before the first progress",
    async (_name, over, size) => {
      await render(
        <DownloadCard
          process={job({
            estimatedTotalSizeBytes: undefined,
            mediaSource: {
              Size: 9e9,
              Bitrate: 20e6,
              RunTimeTicks: 36_000_000_000,
            },
            ...over,
          })}
        />,
      );
      expect(screen.getByText(`372 MB ${size}`)).toBeTruthy();
    },
  );
});
