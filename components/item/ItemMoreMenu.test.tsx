import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render } from "@testing-library/react-native";
import { Linking } from "react-native";
import type { ActionOption, OptionGroup } from "@/components/PlatformDropdown";
import { ItemMoreMenu, ItemOverflowMenu } from "./ItemMoreMenu";

let mockGroups: OptionGroup[] | undefined;
jest.mock("@/components/PlatformDropdown", () => ({
  PlatformDropdown: ({ groups }: { groups: OptionGroup[] }) => {
    mockGroups = groups;
    return null;
  },
}));
jest.mock("@/components/common/HeaderIcon", () => ({ HeaderIcon: () => null }));
jest.mock("@/components/PlayInRemoteSession", () => ({
  PlayInRemoteSessionModal: () => null,
}));
jest.mock("@/components/watchlists/WatchlistSheet", () => ({
  WatchlistSheet: () => null,
}));
const mockOpenSyncPlay = jest.fn();
jest.mock("@/hooks/useSyncPlaySheet", () => ({
  useSyncPlaySheet: () => mockOpenSyncPlay,
}));
let mockStreamystats = false;
jest.mock("@/hooks/useWatchlists", () => ({
  useStreamystatsEnabled: () => mockStreamystats,
}));
let mockSyncPlay = true;
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: mockSyncPlay }),
}));

const mockMarkAsPlayed = jest.fn();
jest.mock("@/hooks/useMarkAsPlayed", () => ({
  useMarkAsPlayed: () => mockMarkAsPlayed,
}));
const mockSetFavorite = jest.fn();
let mockFavorite = false;
jest.mock("@/hooks/useFavorite", () => ({
  useFavorite: () => ({
    isFavorite: mockFavorite,
    favoriteMutation: { mutate: mockSetFavorite },
  }),
}));

const TRAILER = "https://example.com/trailer";
const MOVIE: BaseItemDto = {
  Id: "movie-1",
  Name: "A Movie",
  Type: "Movie",
  RemoteTrailers: [{ Url: TRAILER }],
};

const show = async (
  props: Partial<React.ComponentProps<typeof ItemMoreMenu>> = {},
) => {
  await render(
    <ItemMoreMenu
      item={MOVIE}
      canSyncPlay
      canPlayRemotely
      canAddToWatchlist
      {...props}
    />,
  );
  return (mockGroups?.[0]?.options ?? []) as ActionOption[];
};
const labels = (options: ActionOption[]) => options.map(({ label }) => label);

beforeEach(() => {
  jest.clearAllMocks();
  mockGroups = undefined;
  mockStreamystats = false;
  mockSyncPlay = true;
});

describe("ItemMoreMenu", () => {
  test("lists what the item and the server have", async () => {
    mockStreamystats = true;
    expect(labels(await show({ onShuffle: jest.fn() }))).toEqual([
      "watchlists.add_to_watchlist",
      "player.shuffle",
      "syncplay.title",
      "item_card.play_on_another_device",
      "item_card.play_trailer",
    ]);
  });

  test("leaves out what is not there", async () => {
    expect(
      labels(await show({ canPlayRemotely: false, item: { Id: "a" } })),
    ).toEqual(["syncplay.title"]);
  });

  // A "..." that opens on nothing would be a dead button.
  test("is not drawn with nothing to list", async () => {
    mockSyncPlay = false;
    await show({ canPlayRemotely: false, item: { Id: "a" } });
    expect(mockGroups).toBeUndefined();
  });

  test("starts a group with the episodes it was given", async () => {
    const episodes = ["e1", "e2"].map((Id) => ({
      Id,
      Type: "Episode" as const,
      MediaSources: [{ Id }],
    }));
    const options = await show({ syncPlayItems: episodes });
    options.find(({ label }) => label === "syncplay.title")?.onPress();
    expect(mockOpenSyncPlay).toHaveBeenCalledWith({
      ids: ["e1", "e2"],
      title: "A Movie",
    });
  });

  test("opens the trailer", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    const options = await show();
    options.find(({ label }) => label === "item_card.play_trailer")?.onPress();
    expect(open).toHaveBeenCalledWith(TRAILER);
  });
});

// Android's header keeps the Cast button and this menu.
describe("ItemOverflowMenu", () => {
  const showOverflow = async (
    props: Partial<React.ComponentProps<typeof ItemOverflowMenu>> = {},
  ) => {
    await render(
      <ItemOverflowMenu
        item={MOVIE}
        canSyncPlay={false}
        canPlayRemotely={false}
        canAddToWatchlist={false}
        {...props}
      />,
    );
    return (mockGroups?.[0]?.options ?? []) as ActionOption[];
  };

  test("starts with what has a button of its own on iOS", async () => {
    mockFavorite = false;
    const options = await showOverflow({ playedItem: MOVIE });
    expect(labels(options)).toEqual([
      "common.mark_as_played",
      "music.track_options.add_to_favorites",
      "item_card.play_trailer",
    ]);
    options[0].onPress();
    expect(mockMarkAsPlayed).toHaveBeenCalledWith(true);
    options[1].onPress();
    expect(mockSetFavorite).toHaveBeenCalledWith(true);
  });

  test("takes back what is set already", async () => {
    mockFavorite = true;
    const options = await showOverflow({
      playedItem: { ...MOVIE, UserData: { Key: "", Played: true } },
    });
    expect(labels(options).slice(0, 2)).toEqual([
      "common.mark_as_not_played",
      "music.track_options.remove_from_favorites",
    ]);
    options[0].onPress();
    expect(mockMarkAsPlayed).toHaveBeenCalledWith(false);
    options[1].onPress();
    expect(mockSetFavorite).toHaveBeenCalledWith(false);
  });

  // It would mark the version on the page before.
  test("waits for the picked version's own state", async () => {
    const [played] = await showOverflow({
      playedItem: MOVIE,
      isPlayedPending: true,
    });
    expect(played.disabled).toBe(true);
  });

  test("a series has nothing to mark as played", async () => {
    mockFavorite = false;
    expect(labels(await showOverflow())[0]).toBe(
      "music.track_options.add_to_favorites",
    );
  });
});
