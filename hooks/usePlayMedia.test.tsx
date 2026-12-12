import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { Alert } from "react-native";
import { AUTO_BITRATE_VALUE } from "@/constants/Bitrate";
import type { BitrateRequest } from "@/utils/bitrate";
import { choosePlay, isLatestPlayChoice } from "@/utils/cast/playTarget";
import { usePlayMedia } from "./usePlayMedia";

const mockPush = jest.fn();
const mockPresentFromRequest = jest.fn();
let mockNativeChromeActive = false;
const mockResetStillWatchingSession = jest.fn();
let mockSyncPlayEnabled = false;
const mockSyncPlayItems = jest.fn();
const mockSyncPlaylistItem = jest.fn();
let mockSyncPlaylist: { ItemId: string; PlaylistItemId: string }[] = [];
let mockExternalPlayerSupported = true;
let mockExternalPlayerMode = "off";
const mockPlayExternally = jest.fn();
const mockGetUserItemData = jest.fn();

jest.mock("@/hooks/useExternalPlayer", () => ({
  useExternalPlayer: () => mockPlayExternally,
}));
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom({}), userAtom: atom({ Id: "user-1" }) };
});
jest.mock("@/utils/jellyfin/user-library/getUserItemData", () => ({
  getUserItemData: (...args: unknown[]) => mockGetUserItemData(...args),
}));
let mockNativePlayerPresented = false;

jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({
    enabled: mockSyncPlayEnabled,
    playlist: mockSyncPlaylist,
    playItems: mockSyncPlayItems,
    requestPlaylistItem: mockSyncPlaylistItem,
  }),
}));

jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush }),
}));
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => mockNativePlayerPresented,
}));
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ presentFromRequest: mockPresentFromRequest }),
}));
jest.mock("@/utils/atoms/settings", () => ({
  get isExternalPlayerSupported() {
    return mockExternalPlayerSupported;
  },
  isNativeChromeActive: () => mockNativeChromeActive,
  useSettings: () => ({
    settings: { externalPlayerMode: mockExternalPlayerMode },
  }),
}));
jest.mock("@/utils/stillWatching", () => ({
  resetStillWatchingSession: () => mockResetStillWatchingSession(),
}));
jest.mock("@/utils/log", () => ({ writeErrorLog: jest.fn() }));
jest.mock(
  "react-native-mmkv",
  () => jest.requireActual("@/test-utils/mmkv").mmkvModule,
);
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

/** Plays `item` and answers what the play resolved to. */
const play = async (
  item: BaseItemDto,
  offline = false,
  options?: {
    chooseApp?: boolean;
    externalPlayer?: boolean;
    bitrateValue?: BitrateRequest;
  },
) => {
  const { result } = await renderHook(() => usePlayMedia());
  let played: unknown;
  await act(async () => {
    const { bitrateValue, ...playOptions } = options ?? {};
    played = await result.current(
      { itemId: item.Id!, offline, bitrateValue },
      { item, ...playOptions },
    );
  });
  return played;
};

describe("usePlayMedia", () => {
  let alert: jest.SpyInstance;

  beforeEach(() => {
    mockPush.mockClear();
    mockPresentFromRequest.mockReset().mockResolvedValue(false);
    mockNativeChromeActive = false;
    mockResetStillWatchingSession.mockClear();
    mockSyncPlayEnabled = false;
    mockSyncPlayItems.mockReset().mockResolvedValue(undefined);
    mockSyncPlaylistItem.mockReset().mockResolvedValue(undefined);
    mockSyncPlaylist = [];
    mockExternalPlayerSupported = true;
    mockExternalPlayerMode = "off";
    mockPlayExternally.mockReset().mockResolvedValue(true);
    mockGetUserItemData.mockReset();
    mockNativePlayerPresented = false;
    alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  afterEach(() => {
    alert.mockRestore();
  });

  // A play here is the latest choice, whatever started it (a Shuffle among them): a Continue here or a receiver load
  // still on its way gives way to it.
  test("a play here is the latest play choice", async () => {
    const before = choosePlay();
    await play({ Id: "movie-1", Type: "Movie" });

    expect(isLatestPlayChoice(before)).toBe(false);
  });

  // Continue here stops the receiver before it plays here: it tells the user when nothing played after all.
  test.each([
    ["opens the JS route", () => {}, true],
    [
      "presents the native player",
      () => {
        mockNativeChromeActive = true;
        mockPresentFromRequest.mockResolvedValue(true);
      },
      true,
    ],
    [
      "starts the group's queue",
      () => {
        mockSyncPlayEnabled = true;
      },
      true,
    ],
    [
      "is dropped under a native player still presented",
      () => {
        mockNativeChromeActive = true;
        mockNativePlayerPresented = true;
      },
      false,
    ],
    [
      "the group refuses",
      () => {
        mockSyncPlayEnabled = true;
        mockSyncPlayItems.mockRejectedValue(new Error("offline"));
      },
      false,
    ],
  ])("a play that %s says whether it plays", async (_label, given, plays) => {
    given();

    expect(await play({ Id: "movie-1", Type: "Movie" })).toBe(plays);
  });

  test("a play of an item with nothing to play says it does not play", async () => {
    expect(await play({ Id: "book-1", Type: "Book" })).toBe(false);
  });

  test("opens the player for a movie", async () => {
    await play({ Id: "movie-1", Type: "Movie" });

    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("/player/direct-player?itemId=movie-1"),
    );
    expect(alert).not.toHaveBeenCalled();
  });

  // jellyfin-web 12 starts a new "Still watching?" session whenever the
  // viewer starts playback themselves.
  test("starts a new still watching session on a play", async () => {
    await play({ Id: "episode-1", Type: "Episode" });

    expect(mockResetStillWatchingSession).toHaveBeenCalledTimes(1);
  });

  test("starts the group's queue instead of presenting a solo player", async () => {
    mockSyncPlayEnabled = true;
    mockNativeChromeActive = true;
    await play({ Id: "movie-1", Type: "Movie" });
    expect(mockSyncPlayItems).toHaveBeenCalledWith(["movie-1"], 0, 0);
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockPresentFromRequest).not.toHaveBeenCalled();
  });

  test("a video already in the group's queue starts there, and the queue stays", async () => {
    mockSyncPlayEnabled = true;
    mockSyncPlaylist = [
      { ItemId: "movie-0", PlaylistItemId: "entry-0" },
      { ItemId: "movie-1", PlaylistItemId: "entry-1" },
    ];
    await play({ Id: "movie-1", Type: "Movie" });
    expect(mockSyncPlaylistItem).toHaveBeenCalledWith("entry-1");
    expect(mockSyncPlayItems).not.toHaveBeenCalled();
  });

  test("keeps live television out of a synchronized video group", async () => {
    mockSyncPlayEnabled = true;
    await play({ Id: "channel-1", Type: "TvChannel" });
    expect(mockSyncPlayItems).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(
      "syncplay.title",
      "syncplay.online_video_only",
    );
  });

  // Live TV used to skip the native player and open the JS route. The native
  // player closes the live stream it opens on every way out, as the route did.
  test("plays live television in the native player when it is on", async () => {
    mockNativeChromeActive = true;
    mockPresentFromRequest.mockResolvedValue(true);

    await play({ Id: "channel-1", Type: "TvChannel" });
    await play({ Id: "program-1", Type: "Program" });

    expect(mockPresentFromRequest).toHaveBeenCalledWith(
      { itemId: "channel-1", offline: false },
      { isCurrent: expect.any(Function) },
    );
    expect(mockPresentFromRequest).toHaveBeenCalledWith(
      { itemId: "program-1", offline: false },
      { isCurrent: expect.any(Function) },
    );
    expect(mockPush).not.toHaveBeenCalled();
  });

  test("a native decline still opens the JS route", async () => {
    mockNativeChromeActive = true;

    await play({ Id: "movie-1", Type: "Movie" });

    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("/player/direct-player?itemId=movie-1"),
    );
  });

  // A live channel takes seconds to open, long enough to press it again. The
  // second press replaces the first, whose present then resolves false: that
  // is not a decline, and opening the JS route for it put a second player and
  // a second live stream under the native one.
  test("a play replaced by a newer one does not open the JS route", async () => {
    mockNativeChromeActive = true;
    let settleFirst: (presented: boolean) => void = () => {};
    mockPresentFromRequest
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            settleFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(true);
    const channel = { Id: "channel-1", Type: "TvChannel" } as BaseItemDto;
    const { result } = await renderHook(() => usePlayMedia());
    let firstPlays: unknown;

    await act(async () => {
      const first = result.current(
        { itemId: "channel-1", offline: false },
        { item: channel },
      );
      await result.current(
        { itemId: "channel-1", offline: false },
        { item: channel },
      );
      settleFirst(false);
      firstPlays = await first;
    });

    expect(mockPresentFromRequest).toHaveBeenCalledTimes(2);
    expect(mockPush).not.toHaveBeenCalled();
    // The newer play owns the player: the first did not fail, nobody is to be told it did not play.
    expect(firstPlays).toBe(true);
  });

  // The provider drops a request whose isCurrent() turns false while it
  // negotiates, and closes the live stream it opened.
  const presentAfterLeaving = async (item: BaseItemDto) => {
    mockNativeChromeActive = true;
    let settle: () => void = () => {};
    mockPresentFromRequest.mockImplementationOnce(
      (_req: unknown, options?: { isCurrent?: () => boolean }) =>
        new Promise<boolean>((resolve) => {
          settle = () => resolve(options?.isCurrent?.() !== false);
        }),
    );
    const { result, unmount } = await renderHook(() => usePlayMedia());
    let playing: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      playing = result.current({ itemId: item.Id!, offline: false }, { item });
    });
    await unmount();
    await act(async () => {
      settle();
      await playing;
    });
    return mockPresentFromRequest.mock.results[0].value as Promise<boolean>;
  };

  // A tuner takes seconds to open a channel. A viewer who went back meanwhile
  // got the player over the screen they went to, seconds later.
  test("a live play the viewer left before it opened is dropped", async () => {
    await expect(
      presentAfterLeaving({ Id: "channel-1", Type: "TvChannel" }),
    ).resolves.toBe(false);
    expect(mockPush).not.toHaveBeenCalled();
  });

  // The top shelf route replaces itself with Home before it plays.
  test("a video still opens after the screen that asked for it left", async () => {
    await expect(
      presentAfterLeaving({ Id: "episode-1", Type: "Episode" }),
    ).resolves.toBe(true);
  });

  test("shares the complete queue and selected resume point with the group", async () => {
    mockSyncPlayEnabled = true;
    const { result } = await renderHook(() => usePlayMedia());
    await act(async () => {
      await result.current(
        {
          itemId: "episode-2",
          offline: false,
          playbackPositionTicks: 120_000_000,
        },
        {
          item: { Id: "episode-2", Type: "Episode" },
          preserveShuffleQueue: true,
          queueItemIds: ["episode-3", "episode-2", "episode-1"],
        },
      );
    });

    expect(mockSyncPlayItems).toHaveBeenCalledWith(
      ["episode-3", "episode-2", "episode-1"],
      1,
      120_000_000,
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockPresentFromRequest).not.toHaveBeenCalled();
  });

  // A top shelf play link asks for an item and nothing else. Opening the
  // route at position 0 started a half watched episode from the beginning,
  // and leaving it cleared the resume point on the server.
  test("opens the player without a position for a request that has none", async () => {
    await play({ Id: "episode-1", Type: "Episode" });

    const query = mockPush.mock.calls[0][0].split("?")[1];
    expect(new URLSearchParams(query).get("playbackPosition")).toBe("");
  });

  // REACT-NATIVE-54 / REACT-NATIVE-5H: a Book reached the player from its
  // item page and left the user on a broken player screen.
  test("tells the user a book can't be played instead of opening the player", async () => {
    await play({ Id: "book-1", Type: "Book" });

    expect(mockPush).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(
      "player.error",
      "player.unsupported_item_type",
    );
  });

  // The native player is tried first when it is on; an unplayable item must
  // not get that far either (it was the second Sentry event per tap).
  test("does not hand an unplayable item to the native player", async () => {
    mockNativeChromeActive = true;

    await play({ Id: "season-1", Type: "Season" });

    expect(mockPresentFromRequest).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  describe("external player", () => {
    const movie: BaseItemDto = { Id: "movie-1", Type: "Movie" };

    test("plays every tap in the other app, downloaded or streamed", async () => {
      mockExternalPlayerMode = "external";
      mockNativeChromeActive = true;

      await play(movie, true);
      await play(movie, false);

      expect(mockPlayExternally).toHaveBeenNthCalledWith(
        1,
        { itemId: "movie-1", offline: true },
        movie,
        expect.not.objectContaining({ chooseApp: true }),
      );
      expect(mockPlayExternally).toHaveBeenNthCalledWith(
        2,
        { itemId: "movie-1", offline: false },
        movie,
        expect.anything(),
      );
      expect(mockPresentFromRequest).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
      expect(mockGetUserItemData).not.toHaveBeenCalled();
    });

    describe("a request with only an id", () => {
      // A top shelf or Android TV home screen tile whose item lookup timed out.
      const playId = async () => {
        const { result } = await renderHook(() => usePlayMedia());
        await act(async () => {
          await result.current(
            { itemId: "movie-1", offline: false },
            { item: null },
          );
        });
      };

      // The other app got no title and started a half watched movie at 0.
      test("fetches the item, so the other app gets its title and position", async () => {
        mockExternalPlayerMode = "external";
        const fetched: BaseItemDto = {
          Id: "movie-1",
          Type: "Movie",
          Name: "Movie",
          UserData: { Key: "", PlaybackPositionTicks: 600_000_000 },
        };
        mockGetUserItemData.mockResolvedValue(fetched);

        await playId();

        expect(mockGetUserItemData).toHaveBeenCalledWith(
          expect.objectContaining({ itemId: "movie-1", userId: "user-1" }),
        );
        expect(mockPlayExternally).toHaveBeenCalledWith(
          { itemId: "movie-1", offline: false },
          fetched,
          expect.anything(),
        );
        expect(mockPush).not.toHaveBeenCalled();
      });

      // Live TV stays in the app, and opens only while its screen is still up.
      test("plays Live TV in the app once the fetch shows it", async () => {
        mockExternalPlayerMode = "external";
        mockNativeChromeActive = true;
        mockGetUserItemData.mockResolvedValue({
          Id: "movie-1",
          Type: "TvChannel",
        });

        await playId();

        expect(mockPlayExternally).not.toHaveBeenCalled();
        expect(mockPresentFromRequest).toHaveBeenCalledWith(expect.anything(), {
          isCurrent: expect.any(Function),
        });
      });

      test("says so, and plays nowhere, when the fetch fails", async () => {
        mockExternalPlayerMode = "external";
        mockNativeChromeActive = true;
        mockGetUserItemData.mockRejectedValue(new Error("timeout"));

        await playId();

        expect(alert).toHaveBeenCalledWith(
          "player.error",
          "player.an_error_occurred_while_playing_the_video",
        );
        expect(mockPlayExternally).not.toHaveBeenCalled();
        expect(mockPresentFromRequest).not.toHaveBeenCalled();
        expect(mockPush).not.toHaveBeenCalled();
      });

      // A cast picked on the item page while the lookup ran is the user's later choice.
      test("opens nothing once a later choice came while the item loaded", async () => {
        mockExternalPlayerMode = "external";
        let answer: (item: BaseItemDto | null) => void = () => {};
        mockGetUserItemData.mockReturnValue(
          new Promise((resolve) => (answer = resolve)),
        );
        const { result } = await renderHook(() => usePlayMedia());

        await act(async () => {
          const played = result.current(
            { itemId: "movie-1", offline: false },
            { item: null },
          );
          choosePlay();
          answer({ Id: "movie-1", Type: "Movie" });
          await played;
        });

        expect(mockPlayExternally).not.toHaveBeenCalled();
        expect(alert).not.toHaveBeenCalled();
        expect(mockPush).not.toHaveBeenCalled();
      });

      test("fetches nothing when it plays in the app anyway", async () => {
        await playId();

        expect(mockGetUserItemData).not.toHaveBeenCalled();
        expect(mockPush).toHaveBeenCalled();
      });
    });

    // Asking is the play button's sheet; a play without a pick stays in the app.
    test("plays in the app when the ask mode gets no pick", async () => {
      mockExternalPlayerMode = "ask";

      await play(movie);

      expect(mockPlayExternally).not.toHaveBeenCalled();
      expect(mockPush).toHaveBeenCalled();
    });

    test("plays in the other app when the user picked it", async () => {
      mockExternalPlayerMode = "ask";

      await play(movie, false, { externalPlayer: true, chooseApp: true });

      expect(mockPlayExternally).toHaveBeenCalledWith(
        { itemId: "movie-1", offline: false },
        movie,
        expect.objectContaining({ chooseApp: true }),
      );
      expect(mockPush).not.toHaveBeenCalled();
    });

    test("plays in the app when the user picked this device", async () => {
      mockExternalPlayerMode = "external";

      await play(movie, false, { externalPlayer: false });

      expect(mockPlayExternally).not.toHaveBeenCalled();
      expect(mockPush).toHaveBeenCalled();
    });

    test("plays in the app, and says so, when no other app could be opened", async () => {
      mockExternalPlayerMode = "external";
      mockPlayExternally.mockResolvedValue(false);

      await play(movie);

      expect(alert).toHaveBeenCalledWith(
        "player.error",
        "home.settings.external_player.open_failed",
      );
      expect(mockPush).toHaveBeenCalled();
    });

    // A failed handoff that settled after a newer play opened the in-app
    // player over that play.
    test("a failed handoff replaced by a newer play opens nothing", async () => {
      mockExternalPlayerMode = "external";
      let failFirst: () => void = () => {};
      mockPlayExternally
        .mockImplementationOnce(
          () =>
            new Promise<boolean>((resolve) => {
              failFirst = () => resolve(false);
            }),
        )
        .mockResolvedValueOnce(true);
      const { result } = await renderHook(() => usePlayMedia());

      await act(async () => {
        const first = result.current(
          { itemId: "movie-1", offline: false },
          { item: movie },
        );
        await result.current(
          { itemId: "movie-2", offline: false },
          { item: { Id: "movie-2", Type: "Movie" } },
        );
        failFirst();
        await first;
      });

      expect(mockPlayExternally).toHaveBeenCalledTimes(2);
      expect(alert).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });

    // The plugin can push the setting to a platform that has no handoff.
    test("ignores the setting where media cannot be handed to another app", async () => {
      mockExternalPlayerSupported = false;
      mockExternalPlayerMode = "external";

      await play(movie);

      expect(mockPlayExternally).not.toHaveBeenCalled();
      expect(mockPush).toHaveBeenCalled();
    });

    test("leaves a SyncPlay group's playback to the group", async () => {
      mockExternalPlayerMode = "external";
      mockSyncPlayEnabled = true;

      await play(movie);

      expect(mockPlayExternally).not.toHaveBeenCalled();
      expect(mockSyncPlayItems).toHaveBeenCalled();
    });
  });

  // An item the caller looked up whole (Continue here) goes to the native player, which would fetch it again.
  test("hands a complete item to the native player", async () => {
    mockNativeChromeActive = true;
    mockPresentFromRequest.mockResolvedValue(true);
    const item = { Id: "episode-1", Type: "Episode" } as BaseItemDto;
    const { result } = await renderHook(() => usePlayMedia());

    await act(async () => {
      await result.current(
        { itemId: "episode-1", offline: false },
        { item, itemIsComplete: true },
      );
    });

    expect(mockPresentFromRequest).toHaveBeenCalledWith(
      { itemId: "episode-1", offline: false },
      { item },
    );
  });

  // A list's item carries only some fields: the player looks the item up itself.
  test("leaves the native player its own lookup for a partial item", async () => {
    mockNativeChromeActive = true;
    mockPresentFromRequest.mockResolvedValue(true);

    await play({ Id: "episode-1", Type: "Episode" });

    expect(mockPresentFromRequest).toHaveBeenCalledWith(
      { itemId: "episode-1", offline: false },
      { isCurrent: undefined, item: undefined },
    );
  });

  // Live TV plays without a cap whatever the default quality, as the guide and
  // the channel grid do: Auto never measures for it.
  test("plays live television without a cap under Auto", async () => {
    await play({ Id: "channel-1", Type: "TvChannel" }, false, {
      bitrateValue: AUTO_BITRATE_VALUE,
    });

    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("bitrateValue=max"),
    );
  });

  test("plays live television without a cap when no quality is given", async () => {
    await play({ Id: "program-1", Type: "Program" });

    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("bitrateValue=max"),
    );
  });

  test("keeps a bitrate picked by hand for live television", async () => {
    await play({ Id: "channel-1", Type: "TvChannel" }, false, {
      bitrateValue: 4_000_000,
    });

    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("bitrateValue=4000000"),
    );
  });

  test("keeps Auto for anything but live television", async () => {
    await play({ Id: "movie-1", Type: "Movie" }, false, {
      bitrateValue: AUTO_BITRATE_VALUE,
    });

    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("bitrateValue=auto"),
    );
  });
});
