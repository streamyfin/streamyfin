import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { startShortcuts } from "./startShortcuts";

const playlist = (Id: string, played = true): BaseItemDto => ({
  Id,
  Name: Id,
  UserData: {
    Key: Id,
    ItemId: Id,
    LastPlayedDate: played ? "2026-12-27T12:00:00Z" : null,
  },
});
const song = (AlbumId: string | null): BaseItemDto => ({
  Id: `song of ${AlbumId}`,
  AlbumId,
  Album: AlbumId,
});
const ids = (...args: Parameters<typeof startShortcuts>) =>
  startShortcuts(...args).map(({ id }) => id);

describe("startShortcuts", () => {
  // Ten songs of one playlist can be from ten albums, all played after it.
  test("takes playlists and albums by turns", () => {
    expect(
      ids(
        [playlist("p1"), playlist("p2")],
        ["a1", "a2", "a3", "a4"].map(song),
        5,
      ),
    ).toEqual(["p1", "a1", "p2", "a2", "a3"]);
  });

  test("an album is there once, however many of its songs were played", () => {
    expect(ids([], ["a1", "a1", "a2", "a1"].map(song), 8)).toEqual([
      "a1",
      "a2",
    ]);
  });

  test("leaves out playlists never played, and songs without an album", () => {
    expect(
      ids([playlist("p1"), playlist("p2", false)], [song(null)], 8),
    ).toEqual(["p1"]);
  });
});
