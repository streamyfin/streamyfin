import type { BaseItemKind } from "@jellyfin/sdk/lib/generated-client/models";
import {
  hasNoSource,
  isPlayableItem,
  unplayableReasonKey,
} from "./isPlayableItem";

describe("isPlayableItem", () => {
  test.each<BaseItemKind>([
    "Movie",
    "Episode",
    "Video",
    "MusicVideo",
    "Trailer",
    "Recording",
    "Audio",
    "AudioBook",
  ])("a %s can be played", (type) => {
    expect(isPlayableItem({ Type: type })).toBe(true);
  });

  // Live TV is negotiated through the channel and has its own failure modes;
  // this predicate must never be the reason a channel stops playing.
  test.each<BaseItemKind>([
    "Program",
    "TvChannel",
    "LiveTvChannel",
    "LiveTvProgram",
  ])("live TV (%s) stays playable", (type) => {
    expect(isPlayableItem({ Type: type })).toBe(true);
  });

  // The three kinds production actually sent to the player: a Book from a
  // home row (REACT-NATIVE-54/5H, Android), a Season on Apple TV (same
  // issues) and a plugin Channel opened from the libraries tab
  // (REACT-NATIVE-6V).
  test.each<BaseItemKind>(["Book", "Season", "Channel"])(
    "a %s cannot be played",
    (type) => {
      expect(isPlayableItem({ Type: type })).toBe(false);
    },
  );

  test.each<BaseItemKind>([
    "Series",
    "BoxSet",
    "Folder",
    "CollectionFolder",
    "UserView",
    "Photo",
    "PhotoAlbum",
    "Playlist",
    "MusicAlbum",
    "MusicArtist",
    "Person",
  ])(
    "a %s is a container or a non video item, not something to play",
    (type) => {
      expect(isPlayableItem({ Type: type })).toBe(false);
    },
  );

  test("the server's media type decides when the kind alone would pass", () => {
    expect(isPlayableItem({ Type: "Video", MediaType: "Photo" })).toBe(false);
    expect(isPlayableItem({ MediaType: "Book" })).toBe(false);
    expect(isPlayableItem({ Type: "Movie", MediaType: "Video" })).toBe(true);
  });

  // #2618: a missing episode, or a Gelato title with no source, is listed with
  // LocationType Virtual. Play opened the player on it, which buffered on a
  // black screen forever.
  test.each<BaseItemKind>(["Movie", "Episode"])(
    "a virtual %s, with no file behind it, cannot be played",
    (type) => {
      expect(isPlayableItem({ Type: type, LocationType: "Virtual" })).toBe(
        false,
      );
    },
  );

  test("an item the server streams from elsewhere stays playable", () => {
    expect(isPlayableItem({ Type: "Movie", LocationType: "Remote" })).toBe(
      true,
    );
    expect(isPlayableItem({ Type: "Movie", LocationType: "FileSystem" })).toBe(
      true,
    );
  });

  test.each<BaseItemKind>(["Program", "TvChannel", "LiveTvProgram"])(
    "live TV (%s) stays playable whatever its location type",
    (type) => {
      expect(isPlayableItem({ Type: type, LocationType: "Virtual" })).toBe(
        true,
      );
    },
  );

  // Fail open: an item without a kind (a hand-built DTO, a kind added by a
  // newer server) is left for the server to accept or refuse.
  test("an item of unknown kind is left to the server", () => {
    expect(isPlayableItem({})).toBe(true);
    expect(isPlayableItem({ MediaType: "Unknown" })).toBe(true);
    expect(isPlayableItem({ Type: "SomethingNew" as BaseItemKind })).toBe(true);
  });
});

// The item page hides Download for these and says why Play is missing.
describe("hasNoSource", () => {
  test("a virtual episode has no file to play or download", () => {
    expect(hasNoSource({ Type: "Episode", LocationType: "Virtual" })).toBe(
      true,
    );
  });

  test("a file on disk or a remote source is something to fetch", () => {
    expect(hasNoSource({ Type: "Movie", LocationType: "FileSystem" })).toBe(
      false,
    );
    expect(hasNoSource({ Type: "Movie", LocationType: "Remote" })).toBe(false);
    expect(hasNoSource({ Type: "Movie" })).toBe(false);
  });

  test("a live TV item is never ruled out by its location type", () => {
    expect(hasNoSource({ Type: "TvChannel", LocationType: "Virtual" })).toBe(
      false,
    );
  });
});

describe("unplayableReasonKey", () => {
  // A missing episode is the right kind of item: "can't play this type of
  // item" would be wrong for it.
  test("a virtual episode is said to have no playable source", () => {
    expect(
      unplayableReasonKey({ Type: "Episode", LocationType: "Virtual" }),
    ).toBe("player.no_playable_source");
  });

  test("a book keeps the unsupported kind message", () => {
    expect(unplayableReasonKey({ Type: "Book" })).toBe(
      "player.unsupported_item_type",
    );
  });
});
