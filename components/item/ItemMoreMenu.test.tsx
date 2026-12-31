import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render } from "@testing-library/react-native";
import { Linking } from "react-native";
import type { ActionOption, OptionGroup } from "@/components/PlatformDropdown";
import { ItemMoreMenu } from "./ItemMoreMenu";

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
