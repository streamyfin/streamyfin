import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Alert } from "react-native";
import { AUTO_BITRATE_VALUE } from "@/constants/Bitrate";
import { audioPlayerOpenAtom } from "@/utils/atoms/audioPlayer";
import { remotePanelUpAtom } from "@/utils/atoms/playerPanel";
import type { BitrateRequest } from "@/utils/bitrate";
import {
  choosePlay,
  currentPlayChoice,
  isLatestPlayChoice,
} from "@/utils/cast/playTarget";
import { playWithCompleteItem } from "@/utils/nativePlayer/playWithCompleteItem";
import { usePlayMedia } from "./usePlayMedia";

const mockPush = jest.fn();
const mockPresentFromRequest = jest.fn();
let mockNativeChromeActive = false;
const mockResetStillWatchingSession = jest.fn();
let mockSyncPlayEnabled = false;
const mockSyncPlayItems = jest.fn();
const mockSyncPlaylistItem = jest.fn();
let mockSyncPlaylist: { ItemId: string; PlaylistItemId: string }[] = [];
let mockNativePlayerPresented = false;
const mockReturnToPlayer = jest.fn(
  (_itemId: string, _options?: { whenLoaded?: boolean }) => true,
);
const mockClosePictureInPicture = jest.fn(async () => {});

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
jest.mock("@/modules/mpv-player/src/NativePlayerPresentation", () => ({
  ...jest.requireActual("@/modules/mpv-player/src/NativePlayerPresentation"),
  dismissNativePlayer: async () => {
    mockNativePlayerPresented = false;
  },
}));
jest.mock("@/modules/mpv-player/src/AudioPlayerPresentation", () => ({
  dismissAudioPlayer: async () => {
    mockNativePlayerPresented = false;
  },
}));
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({
    presentFromRequest: mockPresentFromRequest,
    returnToPlayer: mockReturnToPlayer,
    closePictureInPicture: mockClosePictureInPicture,
  }),
}));
jest.mock("@/utils/atoms/settings", () => ({
  isNativeChromeActive: () => mockNativeChromeActive,
  useSettings: () => ({
    settings: {},
  }),
}));
jest.mock("@/utils/stillWatching", () => ({
  resetStillWatchingSession: () => mockResetStillWatchingSession(),
}));

/** Plays `item` and answers what the play resolved to. */
const play = async (item: BaseItemDto, bitrateValue?: BitrateRequest) => {
  const { result } = await renderHook(() => usePlayMedia());
  let played: unknown;
  await act(async () => {
    played = await result.current(
      { itemId: item.Id!, offline: false, bitrateValue },
      { item },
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

  // A group starting a film with the JS player chosen: the audio screen is a native player still presented.
  test("the audio screen gives way to the JS route", async () => {
    const store = getDefaultStore();
    store.set(audioPlayerOpenAtom, true);
    mockNativePlayerPresented = true;

    expect(await play({ Id: "movie-1", Type: "Movie" })).toBe(true);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(store.get(audioPlayerOpenAtom)).toBe(false);
  });

  test("so does the remote's panel", async () => {
    const store = getDefaultStore();
    store.set(remotePanelUpAtom, true);
    mockNativePlayerPresented = true;

    expect(await play({ Id: "movie-1", Type: "Movie" })).toBe(true);
    store.set(remotePanelUpAtom, false);
    expect(mockPush).toHaveBeenCalledTimes(1);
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

  // The group's launch leaves a player in its picture in picture window: this
  // play is the viewer's.
  test("brings the player back from its window for a play in a group", async () => {
    mockSyncPlayEnabled = true;
    await play({ Id: "movie-1", Type: "Movie" });
    // Named: the group may not have started it yet, and the window still
    // plays another one.
    expect(mockReturnToPlayer.mock.calls).toEqual([
      ["movie-1", { whenLoaded: true }],
    ]);

    mockSyncPlayItems.mockRejectedValue(new Error("offline"));
    await play({ Id: "movie-1", Type: "Movie" });
    expect(mockReturnToPlayer).toHaveBeenCalledTimes(1);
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
      { signal: expect.any(AbortSignal) },
    );
    expect(mockPresentFromRequest).toHaveBeenCalledWith(
      { itemId: "program-1", offline: false },
      { signal: expect.any(AbortSignal) },
    );
    expect(mockPush).not.toHaveBeenCalled();
  });

  // With the JS player picked in the settings meanwhile, the native one played
  // on in its picture in picture window and the press was dropped.
  test("closes a player in its picture in picture window before the JS route opens", async () => {
    mockNativePlayerPresented = true;
    mockClosePictureInPicture.mockImplementationOnce(async () => {
      expect(mockPush).not.toHaveBeenCalled();
      mockNativePlayerPresented = false;
    });

    expect(await play({ Id: "movie-1", Type: "Movie" })).toBe(true);

    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  test("a newer play wins while the picture in picture window closes", async () => {
    mockNativePlayerPresented = true;
    const { result } = await renderHook(() => usePlayMedia());
    mockClosePictureInPicture.mockImplementationOnce(async () => {
      mockNativePlayerPresented = false;
      await result.current({ itemId: "movie-2", offline: false });
    });

    await act(async () => {
      expect(await result.current({ itemId: "movie-1", offline: false })).toBe(
        true,
      );
    });
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("itemId=movie-2"),
    );
  });

  test("leaving a live channel while PiP closes cancels navigation", async () => {
    mockNativePlayerPresented = true;
    let closed!: () => void;
    mockClosePictureInPicture.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          closed = resolve;
        }),
    );
    const { result, unmount } = await renderHook(() => usePlayMedia());
    const playing = result.current(
      { itemId: "channel-1", offline: false },
      { item: { Id: "channel-1", Type: "TvChannel" } },
    );
    await unmount();
    mockNativePlayerPresented = false;
    closed();
    await expect(playing).resolves.toBe(false);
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

  // The provider drops a request whose signal is aborted while it negotiates,
  // and gives back what the server opened for it.
  const presentAfterLeaving = async (
    item: BaseItemDto,
    options?: { outlivesScreen?: boolean },
  ) => {
    mockNativeChromeActive = true;
    let settle: () => void = () => {};
    mockPresentFromRequest.mockImplementationOnce(
      (_req: unknown, options?: { signal?: AbortSignal }) =>
        new Promise<boolean>((resolve) => {
          settle = () => resolve(options?.signal?.aborted !== true);
        }),
    );
    const { result, unmount } = await renderHook(() => usePlayMedia());
    let playing: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      playing = result.current(
        { itemId: item.Id!, offline: false },
        { item, ...options },
      );
    });
    await unmount();
    await act(async () => {
      settle();
      await playing;
    });
    return mockPresentFromRequest.mock.results[0].value as Promise<boolean>;
  };

  // A tuner takes seconds to open a channel, a server as long to convert a
  // film. A viewer who went back meanwhile got the player over the screen they
  // went to, seconds later.
  test.each(["TvChannel", "Movie"] as const)(
    "a %s the viewer left before it opened is dropped",
    async (Type) => {
      await expect(presentAfterLeaving({ Id: "item-1", Type })).resolves.toBe(
        false,
      );
      expect(mockPush).not.toHaveBeenCalled();
    },
  );

  // The top shelf route replaces itself with Home before it plays.
  test("a video still opens after the screen that asked for it left", async () => {
    await expect(
      presentAfterLeaving(
        { Id: "episode-1", Type: "Episode" },
        { outlivesScreen: true },
      ),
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

  // Play pressed before the item page's complete item arrived plays seconds later, through the playMedia of the press.
  describe("a group left or joined while a play waits for its item", () => {
    const item = { Id: "movie-1", Type: "Movie" } as BaseItemDto;
    /** Presses Play in or out of a group, changes that while the item is on its way, then lets the item arrive. */
    const playAcross = async (inGroup: { before: boolean; after: boolean }) => {
      mockNativeChromeActive = true;
      mockPresentFromRequest.mockResolvedValue(true);
      mockSyncPlayEnabled = inGroup.before;
      const { result, rerender } = await renderHook(() => usePlayMedia());
      let itemArrives: (complete: BaseItemDto) => void = () => {};
      const playing = playWithCompleteItem(
        result.current,
        { itemId: "movie-1", offline: false },
        {
          item,
          loadCompleteItem: () =>
            new Promise((resolve) => {
              itemArrives = resolve;
            }),
        },
        currentPlayChoice(),
        () => true,
      );
      mockSyncPlayEnabled = inGroup.after;
      await rerender(undefined);
      await act(async () => {
        itemArrives(item);
        await playing;
      });
    };

    test("left: it plays on this device", async () => {
      await playAcross({ before: true, after: false });

      expect(mockSyncPlayItems).not.toHaveBeenCalled();
      expect(mockPresentFromRequest).toHaveBeenCalledTimes(1);
    });

    test("joined: it plays for the group", async () => {
      await playAcross({ before: false, after: true });

      expect(mockPresentFromRequest).not.toHaveBeenCalled();
      expect(mockSyncPlayItems).toHaveBeenCalledWith(["movie-1"], 0, 0);
    });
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
      { signal: expect.any(AbortSignal), item },
    );
  });

  // A list's item carries only some fields: the player looks the item up itself.
  test("leaves the native player its own lookup for a partial item", async () => {
    mockNativeChromeActive = true;
    mockPresentFromRequest.mockResolvedValue(true);

    await play({ Id: "episode-1", Type: "Episode" });

    expect(mockPresentFromRequest).toHaveBeenCalledWith(
      { itemId: "episode-1", offline: false },
      { signal: expect.any(AbortSignal), item: undefined },
    );
  });

  // Live TV plays without a cap whatever the default quality, as the guide and
  // the channel grid do: Auto never measures for it.
  test("plays live television without a cap under Auto", async () => {
    await play({ Id: "channel-1", Type: "TvChannel" }, AUTO_BITRATE_VALUE);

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
    await play({ Id: "channel-1", Type: "TvChannel" }, 4_000_000);

    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("bitrateValue=4000000"),
    );
  });

  test("keeps Auto for anything but live television", async () => {
    await play({ Id: "movie-1", Type: "Movie" }, AUTO_BITRATE_VALUE);

    expect(mockPush).toHaveBeenCalledWith(
      expect.stringContaining("bitrateValue=auto"),
    );
  });
});
