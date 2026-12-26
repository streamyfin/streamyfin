import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import * as Sentry from "@sentry/react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import {
  DOWNLOAD_RECORD_KEY_PREFIX,
  OFFLINE_PROGRESS_PENDING_KEY,
} from "@/constants/Downloads";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import {
  clearAllDownloadedItems,
  getDownloadedItemById,
  removeDownloadedItem,
} from "@/providers/Downloads/database";
import type { DownloadedItem } from "@/providers/Downloads/types";
import { addDownloadedItem } from "@/test-utils/downloadedItems";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv, fillDisk } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { isExpectedError } from "@/utils/errors";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { getOfflineProgress } from "@/utils/offlineProgressQueue";
import { useMarkAsPlayed } from "./useMarkAsPlayed";
import { usePlaybackManager } from "./usePlaybackManager";

const RUNTIME = 100 * JELLYFIN_TICKS_PER_SECOND;
/** Where the download of movie-1 is kept. It has no source, so its item stands for it. */
const MOVIE_RECORD_KEY = `${DOWNLOAD_RECORD_KEY_PREFIX}movie-1.movie-1`;
const mockNetwork = { isConnected: true, serverConnected: true };

jest.mock("@/providers/JellyfinProvider", () => {
  const { makeApi: make } = jest.requireActual("@/test-utils/jellyfinApi");
  const { makeJellyfinAtomsModule } = jest.requireActual(
    "@/test-utils/jellyfinProvider",
  );
  const mockApi = make();
  return { ...makeJellyfinAtomsModule(mockApi, { Id: "alice" }), mockApi };
});
jest.mock("./useNetworkStatus", () => ({
  useNetworkStatus: () => mockNetwork,
}));
// The provider hands these out as they are: what is saved goes through the
// real downloads database, down to the storage.
jest.mock("@/providers/DownloadProvider", () => {
  const database = jest.requireActual("@/providers/Downloads/database");
  return {
    useDownload: () => ({
      getDownloadedItemById: database.getDownloadedItemById,
      updateDownloadedItem: database.updateDownloadedItem,
      getDownloadedItems: database.getAllDownloadedItems,
    }),
  };
});

const api: ReturnType<typeof makeApi> = jest.requireMock(
  "@/providers/JellyfinProvider",
).mockApi;

const userData = (id = "movie-1") => getDownloadedItemById(id)?.item.UserData;

const progressAt = (fraction: number, ItemId = "movie-1") => ({
  ItemId,
  PositionTicks: RUNTIME * fraction,
});

// RNTL 14 renders asynchronously.
const manager = async () =>
  (await renderHook(() => usePlaybackManager(), { wrapper: QueryWrapper }))
    .result.current;

const download = (id: string) =>
  addDownloadedItem({
    item: {
      Id: id,
      Type: "Movie",
      RunTimeTicks: RUNTIME,
      UserData: { Key: "", Played: false, PlaybackPositionTicks: 0 },
    },
    videoFilePath: `file:///downloads/${id}.mkv`,
  } as unknown as DownloadedItem);

const sent = () => api.mock.history.post.map((request) => request.url);

beforeEach(() => {
  clearMmkv();
  clearAllDownloadedItems();
  download("movie-1");
  mockNetwork.isConnected = true;
  mockNetwork.serverConnected = true;
  api.mock.reset();
  api.mock.onPost().reply(204);
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

const goOffline = () => {
  mockNetwork.isConnected = false;
  mockNetwork.serverConnected = false;
};

describe("a download played while the disk is full", () => {
  it("lets playback go on when its position cannot be saved", async () => {
    goOffline();
    const { saveLocalPlaybackProgress } = await manager();
    fillDisk();

    // The player calls it from an effect: thrown, the error takes the screen.
    expect(() => saveLocalPlaybackProgress(progressAt(0.4))).not.toThrow();
    expect(userData()?.PlaybackPositionTicks).toBe(0);
  });

  it("still reports the position to the server", async () => {
    const { reportPlaybackProgress } = await manager();
    fillDisk();

    await reportPlaybackProgress(progressAt(0.4));

    expect(JSON.parse(api.mock.history.post[0].data)).toMatchObject(
      progressAt(0.4),
    );
  });

  it("lets playback reach the end", async () => {
    goOffline();
    const { saveLocalPlaybackProgress } = await manager();
    fillDisk();

    expect(() => saveLocalPlaybackProgress(progressAt(0.99))).not.toThrow();
    expect(userData()?.Played).toBe(false);
  });

  // The small queue can still fit where a download's record does not.
  it("queues no position for the offline sync that is not on the device", async () => {
    goOffline();
    const { saveLocalPlaybackProgress } = await manager();
    fillDisk({ except: OFFLINE_PROGRESS_PENDING_KEY });

    saveLocalPlaybackProgress(progressAt(0.4));

    expect(getOfflineProgress("alice")).toEqual({});
  });

  it("queues none either when the server refuses the report", async () => {
    download("movie-refused");
    api.mock.onPost().reply(502);
    const { reportPlaybackProgress } = await manager();
    fillDisk({ except: OFFLINE_PROGRESS_PENDING_KEY });

    await reportPlaybackProgress(progressAt(0.4, "movie-refused"));

    expect(getOfflineProgress("alice")).toEqual({});
  });

  it("never throws when the queue is what cannot be saved", async () => {
    api.mock.onPost().reply(502);
    const { saveLocalPlaybackProgress, reportRemotePlaybackProgress } =
      await manager();
    saveLocalPlaybackProgress(progressAt(0.4));
    fillDisk();

    await expect(
      reportRemotePlaybackProgress(progressAt(0.4)),
    ).resolves.toBeUndefined();
  });

  // The sync drops a queued stamp the record no longer carries.
  it("leaves a newer mark in the queue when a later position cannot be saved", async () => {
    const { saveLocalPlaybackProgress } = await manager();
    saveLocalPlaybackProgress(progressAt(0.4));
    await new Promise((resolve) => setTimeout(resolve, 2));
    goOffline();
    await (await manager()).markItemPlayed("movie-1");
    const marked = userData()?.LastPlayedDate;
    mockNetwork.isConnected = true;
    mockNetwork.serverConnected = true;
    api.mock.onPost().reply(503);
    const { reportPlaybackProgress } = await manager();
    fillDisk({ except: OFFLINE_PROGRESS_PENDING_KEY });

    await reportPlaybackProgress(progressAt(0.5));

    expect(getOfflineProgress("alice")).toEqual({ "movie-1": marked });
  });

  it("saves and queues the next position once there is room again", async () => {
    goOffline();
    const { saveLocalPlaybackProgress } = await manager();
    const { freeSpace } = fillDisk();
    saveLocalPlaybackProgress(progressAt(0.4));
    freeSpace();

    saveLocalPlaybackProgress(progressAt(0.5));

    expect(userData()?.PlaybackPositionTicks).toBe(RUNTIME * 0.5);
    expect(getOfflineProgress("alice")).toEqual({
      "movie-1": userData()?.LastPlayedDate,
    });
  });

  // Progress is saved every few seconds for as long as the video plays.
  it("logs it once for a title, however long it plays", async () => {
    download("movie-logged");
    const { saveLocalPlaybackProgress } = await manager();
    fillDisk();

    for (const fraction of [0.4, 0.5, 0.6]) {
      saveLocalPlaybackProgress(progressAt(fraction, "movie-logged"));
    }

    expect(writeErrorLog).toHaveBeenCalledTimes(1);
  });
});

describe("a download marked while the disk is full", () => {
  it.each([
    ["watched", "markItemPlayed"],
    ["unwatched", "markItemUnplayed"],
  ] as const)("is still marked %s on the server", async (_, mark) => {
    api.mock.onAny().reply(200, {});
    const playback = await manager();
    fillDisk();

    await playback[mark]("movie-1");

    const requests = [...api.mock.history.post, ...api.mock.history.delete];
    expect(requests.map((request) => request.url)).toEqual([
      expect.stringContaining("/UserPlayedItems/movie-1"),
    ]);
  });

  // Kept nowhere: the caller has to take the mark back off the screen.
  it.each([
    ["watched", "markItemPlayed"],
    ["unwatched", "markItemUnplayed"],
  ] as const)("says so when it can be marked %s nowhere", async (_, mark) => {
    goOffline();
    const playback = await manager();
    fillDisk({ except: OFFLINE_PROGRESS_PENDING_KEY });

    const refusal = await playback[mark]("movie-1").catch((error) => error);

    expect(isExpectedError(refusal)).toBe(true);
    expect(sent()).toEqual([]);
    expect(getOfflineProgress("alice")).toEqual({});
  });

  // Kept on the device alone, no sync would ever send it.
  it.each([
    ["watched", "markItemPlayed"],
    ["unwatched", "markItemUnplayed"],
  ] as const)(
    "takes back the %s mark when it cannot be queued",
    async (_, mark) => {
      goOffline();
      const playback = await manager();
      const before = userData();
      fillDisk({ except: MOVIE_RECORD_KEY });

      const refusal = await playback[mark]("movie-1").catch((error) => error);

      expect(isExpectedError(refusal)).toBe(true);
      expect(userData()).toEqual(before);
    },
  );

  it.each([
    ["watched", "markItemPlayed"],
    ["unwatched", "markItemUnplayed"],
  ] as const)(
    "takes back the %s mark the server refused when it cannot be queued",
    async (_, mark) => {
      api.mock.onPost().reply(503);
      api.mock.onDelete().reply(503);
      const playback = await manager();
      const before = userData();
      fillDisk({ except: MOVIE_RECORD_KEY });

      await expect(playback[mark]("movie-1")).rejects.toThrow("503");

      expect(userData()).toEqual(before);
    },
  );

  // Queued before the request went out: the sync still sends it.
  it("keeps a queued mark the server refused once the disk is full", async () => {
    mockNetwork.serverConnected = false;
    const { markItemPlayed } = await manager();
    api.mock.onPost().reply(() => {
      fillDisk({ except: MOVIE_RECORD_KEY });
      return [503];
    });

    await expect(markItemPlayed("movie-1")).rejects.toThrow("503");

    expect(userData()?.Played).toBe(true);
    expect(getOfflineProgress("alice")).toEqual({
      "movie-1": userData()?.LastPlayedDate,
    });
  });

  // Refused by the queue before the request went out, then taken by it.
  it("queues a mark the server refused once there is room again", async () => {
    mockNetwork.serverConnected = false;
    const { markItemPlayed } = await manager();
    const { freeSpace } = fillDisk({ except: MOVIE_RECORD_KEY });
    api.mock.onPost().reply(() => {
      expect(getOfflineProgress("alice")).toEqual({});
      freeSpace();
      return [503];
    });

    await expect(markItemPlayed("movie-1")).rejects.toThrow("503");

    expect(userData()?.Played).toBe(true);
    expect(getOfflineProgress("alice")).toEqual({
      "movie-1": userData()?.LastPlayedDate,
    });
  });

  it.each([
    ["watched", "markItemPlayed"],
    ["unwatched", "markItemUnplayed"],
  ] as const)(
    "keeps the position saved while the server was refusing the %s mark",
    async (_, mark) => {
      const playback = await manager();
      const refuse = async (): Promise<[number]> => {
        await new Promise((resolve) => setTimeout(resolve, 2));
        playback.saveLocalPlaybackProgress(progressAt(0.5));
        fillDisk({ except: MOVIE_RECORD_KEY });
        return [503];
      };
      api.mock.onPost().reply(refuse);
      api.mock.onDelete().reply(refuse);

      await expect(playback[mark]("movie-1")).rejects.toThrow("503");

      expect(userData()?.PlaybackPositionTicks).toBe(RUNTIME * 0.5);
    },
  );

  it("does not bring back a download deleted while the server was refusing its mark", async () => {
    const { markItemPlayed } = await manager();
    api.mock.onPost().reply(() => {
      removeDownloadedItem("movie-1");
      fillDisk({ except: MOVIE_RECORD_KEY });
      return [503];
    });

    await expect(markItemPlayed("movie-1")).rejects.toThrow("503");

    expect(getDownloadedItemById("movie-1")).toBeUndefined();
  });

  // Offline, the callers refresh no list: one read before the mark was taken
  // back would keep showing it.
  it.each([
    ["watched", "markItemPlayed", false],
    ["unwatched", "markItemUnplayed", true],
  ] as const)(
    "shows an open list the %s mark was taken back",
    async (_, mark, played) => {
      goOffline();
      if (played) await (await manager()).markItemPlayed("movie-1");
      const { result } = await renderHook(
        () => ({
          playback: usePlaybackManager(),
          list: useQuery({
            queryKey: ["episodes", "season-1"],
            queryFn: () => userData()?.Played ?? null,
            networkMode: "always",
            staleTime: Number.POSITIVE_INFINITY,
          }),
        }),
        { wrapper: QueryWrapper },
      );
      await waitFor(() => expect(result.current.list.data).toBe(played));
      fillDisk({ except: MOVIE_RECORD_KEY });

      await act(async () => {
        await expect(
          result.current.playback[mark]("movie-1"),
        ).rejects.toThrow();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(result.current.list.data).toBe(played);
    },
  );

  it("queues no mark the server refused and the device could not keep", async () => {
    api.mock.onPost().reply(503);
    const { markItemPlayed } = await manager();
    fillDisk({ except: OFFLINE_PROGRESS_PENDING_KEY });

    await expect(markItemPlayed("movie-1")).rejects.toThrow("503");

    expect(getOfflineProgress("alice")).toEqual({});
  });

  describe("from the watched button", () => {
    /** Presses it with the real log, and reads the screen before and after. */
    const press = async (played: boolean) => {
      jest
        .mocked(logAndCaptureError)
        .mockImplementationOnce(
          jest.requireActual("@/utils/log").logAndCaptureError,
        );
      const { result } = await renderHook(
        () => ({
          toggle: useMarkAsPlayed([{ Id: "movie-1" }]),
          queryClient: useQueryClient(),
        }),
        { wrapper: QueryWrapper },
      );
      const { queryClient, toggle } = result.current;
      const queryKey = ["item", "movie-1"];
      const shown = () =>
        queryClient.getQueryData<BaseItemDto>(queryKey)?.UserData?.Played;
      queryClient.setQueryData(queryKey, { UserData: { Played: !played } });

      const marking = toggle(played);
      const pressed = shown();
      await marking;
      return { pressed, settled: shown() };
    };

    it.each([
      ["watched", true],
      ["unwatched", false],
    ])(
      "undoes the %s mark kept nowhere without a Sentry event",
      async (_, played) => {
        goOffline();
        fillDisk();

        expect(await press(played)).toEqual({
          pressed: played,
          settled: !played,
        });

        expect(logAndCaptureError).toHaveBeenCalledTimes(1);
        expect(Sentry.captureException).not.toHaveBeenCalled();
      },
    );

    it("still sends Sentry a mark the server failed on", async () => {
      api.mock.onPost().reply(500);
      fillDisk();

      expect(await press(true)).toEqual({ pressed: true, settled: false });

      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });
  });
});
