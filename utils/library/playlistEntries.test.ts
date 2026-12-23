import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  pageItemsWithEntryIds,
  pickPlaylistEntryId,
  withPlaylistEntries,
} from "./playlistEntries";

const mockGetPlaylistItems = jest.fn();
jest.mock("@jellyfin/sdk/lib/utils/api", () => ({
  getPlaylistApi: () => ({ getPlaylistItems: mockGetPlaylistItems }),
}));

const entry = (Id: string, PlaylistItemId: string): BaseItemDto => ({
  Id,
  PlaylistItemId,
});

describe("pickPlaylistEntryId", () => {
  const entries = [entry("x", "E1"), entry("y", "E2"), entry("x", "E3")];

  test("takes the entry id, not the media id, of a video listed once", () => {
    expect(pickPlaylistEntryId(entries, "y", 0)).toBe("E2");
  });

  test("tells two listings of the same video apart by their order", () => {
    expect(pickPlaylistEntryId(entries, "x", 0)).toBe("E1");
    expect(pickPlaylistEntryId(entries, "x", 1)).toBe("E3");
  });

  test("answers nothing for a listing the playlist does not hold", () => {
    expect(pickPlaylistEntryId(entries, "x", 2)).toBeUndefined();
    expect(pickPlaylistEntryId(entries, "z", 0)).toBeUndefined();
  });
});

describe("withPlaylistEntries", () => {
  beforeEach(() => mockGetPlaylistItems.mockReset());

  const fetch = (Items: BaseItemDto[]) =>
    withPlaylistEntries({} as never, "u", "p", { Items });

  test("asks nothing when the rows carry their entry ids", async () => {
    await fetch([entry("x", "E1")]);
    expect(mockGetPlaylistItems).not.toHaveBeenCalled();
  });

  test("keeps the playlist's entries with a page that lacks them, as on Jellyfin 10.10", async () => {
    mockGetPlaylistItems.mockResolvedValue({
      data: { Items: [{ ...entry("x", "E1"), Name: "Film" }] },
    });
    const page = await fetch([{ Id: "x" }]);
    expect(mockGetPlaylistItems).toHaveBeenCalledWith({
      playlistId: "p",
      userId: "u",
    });
    expect(page.PlaylistEntries).toEqual([entry("x", "E1")]);
  });

  test("still answers the page when the entries cannot be read", async () => {
    mockGetPlaylistItems.mockRejectedValue(new Error("offline"));
    await expect(fetch([{ Id: "x" }])).resolves.toEqual({
      Items: [{ Id: "x" }],
    });
  });
});

describe("pageItemsWithEntryIds", () => {
  const snapshot = [entry("x", "E1"), entry("x", "E2"), entry("x", "E3")];
  const ids = (items: BaseItemDto[]) => items.map((i) => i.PlaylistItemId);

  // The id is fixed when the row is drawn: another editor removing E1 later
  // must not turn a removal of the E2 row into a removal of E3.
  test("gives each copy its own entry id, across pages", () => {
    const rows = pageItemsWithEntryIds([
      { Items: [{ Id: "x" }, { Id: "x" }], PlaylistEntries: snapshot },
      { Items: [{ Id: "x" }], PlaylistEntries: snapshot },
    ]);
    expect(ids(rows)).toEqual(["E1", "E2", "E3"]);
  });

  test("keeps an id the server sent, and never invents one", () => {
    const rows = pageItemsWithEntryIds([
      { Items: [entry("y", "E9")] },
      { Items: [{ Id: "x" }] },
      null,
    ]);
    expect(ids(rows)).toEqual(["E9", undefined]);
  });
});
