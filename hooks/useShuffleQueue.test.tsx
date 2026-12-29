import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { useShuffleQueue } from "./useShuffleQueue";

const mockPlayMedia = jest.fn();
const mockSetShuffleQueue = jest.fn();
// getDefaultPlaySettings always hands a quality back, Auto at the least.
const AUTO = { key: "Auto", value: undefined };
let mockDefaultBitrate: { key: string; value?: number } = AUTO;

jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia: () => mockPlayMedia,
}));
jest.mock("jotai", () => ({
  ...jest.requireActual("jotai"),
  useSetAtom: () => mockSetShuffleQueue,
}));
let mockDownload: Partial<DownloadedItem> | undefined;
jest.mock("@/providers/Downloads/database", () => ({
  getDownloadedItemById: () => mockDownload,
}));
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => "12.0.0",
}));
jest.mock("@/utils/jellyfin/getDefaultPlaySettings", () => ({
  // Where an item starts is covered by getDefaultPlaySettings.test.ts.
  getAdjacentStartTicks: (item: BaseItemDto) =>
    item.UserData?.PlaybackPositionTicks,
  getDefaultPlaySettings: (item: BaseItemDto) => ({
    mediaSource: item.MediaSources?.[0] ?? { Id: "source" },
    audioIndex: 0,
    subtitleIndex: -1,
    bitrate: mockDefaultBitrate,
  }),
}));
jest.mock("@/utils/shuffle", () => ({
  shuffle: (items: BaseItemDto[]) => [...items].reverse(),
}));

describe("useShuffleQueue", () => {
  beforeEach(() => {
    mockPlayMedia.mockReset().mockResolvedValue(undefined);
    mockSetShuffleQueue.mockReset();
  });

  test("forwards every playable shuffled episode to the shared play queue", async () => {
    const first: BaseItemDto = { Id: "episode-1", Type: "Episode" };
    const second: BaseItemDto = {
      Id: "episode-2",
      Type: "Episode",
      UserData: { Key: "", PlaybackPositionTicks: 40_000_000 },
    };
    const { result } = await renderHook(() => useShuffleQueue());
    await act(async () => {
      result.current.startShuffle([
        first,
        { Id: "missing", LocationType: "Virtual" },
        { Name: "No item ID" },
        second,
      ]);
    });

    expect(mockPlayMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: "episode-2",
        playbackPositionTicks: 40_000_000,
        offline: false,
      }),
      {
        preserveShuffleQueue: true,
        item: second,
        queueItemIds: ["episode-2", "episode-1"],
      },
    );
    expect(mockSetShuffleQueue).toHaveBeenCalledWith({
      items: [second, first],
    });
  });

  test("does not launch a queue containing only missing media", async () => {
    const { result } = await renderHook(() => useShuffleQueue());
    await act(async () => {
      result.current.startShuffle([
        { Id: "missing", LocationType: "Virtual" },
        {},
      ]);
    });

    expect(mockPlayMedia).not.toHaveBeenCalled();
    expect(mockSetShuffleQueue).not.toHaveBeenCalled();
  });

  // The mocked defaults are track 0 without subtitles. Records written by 0.51
  // and older name no tracks: those start on the defaults, as they always did.
  test.each([
    ["the languages it was made in", { isTranscoded: false }, [2, -1]],
    ["its defaults when the record is too old to name any", {}, [0, -1]],
  ])(
    "starts a download on %s",
    async (_, made, [audioIndex, subtitleIndex]) => {
      mockDownload = {
        mediaSource: { Id: "source" },
        userData: { audioStreamIndex: 2, subtitleStreamIndex: -1, ...made },
      } as Partial<DownloadedItem>;
      const { result } = await renderHook(() => useShuffleQueue());
      await act(async () => {
        result.current.startShuffle([{ Id: "episode-1", Type: "Episode" }], {
          isOffline: true,
        });
      });
      mockDownload = undefined;

      expect(mockPlayMedia).toHaveBeenCalledWith(
        expect.objectContaining({
          itemId: "episode-1",
          offline: true,
          audioIndex,
          subtitleIndex,
        }),
        expect.anything(),
      );
    },
  );

  // CodeRabbit on #2958: looked for in the server's first version, the subtitle
  // recorded for another one was taken for missing.
  test("finds a download's subtitle in the version downloaded", async () => {
    mockDownload = {
      mediaSource: {
        Id: "downloaded-version",
        MediaStreams: [{ Type: "Subtitle", Index: 3, DeliveryMethod: "Embed" }],
      },
      userData: {
        audioStreamIndex: 2,
        subtitleStreamIndex: 3,
        isTranscoded: false,
      },
    };
    const { result } = await renderHook(() => useShuffleQueue());
    await act(async () => {
      result.current.startShuffle(
        [
          {
            Id: "episode-1",
            Type: "Episode",
            MediaSources: [{ Id: "server-version", MediaStreams: [] }],
          },
        ],
        { isOffline: true },
      );
    });
    mockDownload = undefined;

    expect(mockPlayMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaSourceId: "downloaded-version",
        subtitleIndex: 3,
      }),
      expect.anything(),
    );
  });

  // Read as its value, Auto had none and the queue played without a cap.
  test("starts the queue at the default quality, Auto included", async () => {
    const { result } = await renderHook(() => useShuffleQueue());
    await act(async () => {
      result.current.startQueue([{ Id: "episode-1", Type: "Episode" }]);
    });

    expect(mockPlayMedia).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: "episode-1", bitrateValue: "auto" }),
      expect.anything(),
    );
  });

  // Saying no quality would leave it to the default, which this is already.
  test("says Max when Max is the default quality", async () => {
    mockDefaultBitrate = { key: "Max", value: undefined };
    try {
      const { result } = await renderHook(() => useShuffleQueue());
      await act(async () => {
        result.current.startQueue([{ Id: "episode-1", Type: "Episode" }]);
      });

      expect(mockPlayMedia).toHaveBeenCalledWith(
        expect.objectContaining({ bitrateValue: "max" }),
        expect.anything(),
      );
    } finally {
      mockDefaultBitrate = AUTO;
    }
  });
});
