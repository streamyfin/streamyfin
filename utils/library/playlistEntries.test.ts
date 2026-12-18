import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { pickPlaylistEntryId, resolvePlaylistEntryId } from "./playlistEntries";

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

  test("refuses a listing the playlist no longer holds instead of picking another copy", () => {
    // The grid showed two copies of "x"; another editor removed the second.
    const afterRemoval = [entry("x", "E1"), entry("y", "E2")];
    expect(pickPlaylistEntryId(afterRemoval, "x", 1)).toBeUndefined();
  });

  test("answers nothing for a video the playlist does not hold", () => {
    expect(pickPlaylistEntryId(entries, "z", 0)).toBeUndefined();
  });
});

describe("resolvePlaylistEntryId", () => {
  beforeEach(() => mockGetPlaylistItems.mockReset());

  test("uses the entry id the list carries and asks the server nothing", async () => {
    const id = await resolvePlaylistEntryId(
      {} as never,
      "u",
      "p",
      entry("x", "E9"),
      0,
    );
    expect(id).toBe("E9");
    expect(mockGetPlaylistItems).not.toHaveBeenCalled();
  });

  test("looks it up in the playlist when the list has none, as on Jellyfin 10.10", async () => {
    mockGetPlaylistItems.mockResolvedValue({
      data: { Items: [entry("x", "E1"), entry("x", "E2")] },
    });
    const id = await resolvePlaylistEntryId(
      {} as never,
      "u",
      "p",
      { Id: "x" },
      1,
    );
    expect(mockGetPlaylistItems).toHaveBeenCalledWith({
      playlistId: "p",
      userId: "u",
    });
    // The media id "x" must never be sent as the entry id.
    expect(id).toBe("E2");
  });
});
