import { MUSIC_PLAY_QUEUE_MAX_ITEMS } from "@/constants/Music";
import {
  buildFolderSongsPageQuery,
  buildMusicQueueQuery,
  buildSongsPageQuery,
  buildSubfoldersQuery,
  SONGS_TAB_ORDER,
} from "./musicQueries";

const page = { startIndex: 100, limit: 100 };

describe("the Songs tab", () => {
  // A song's SortName starts with its disc and track number, so it would list
  // every first track before every second one. It only breaks ties: by title
  // alone, 10.11 ordered songs of the same title differently in Play all.
  it("lists every song below the library by title", () => {
    expect(buildSongsPageQuery("user-1", "library-1", page)).toEqual({
      userId: "user-1",
      parentId: "library-1",
      recursive: true,
      includeItemTypes: ["Audio"],
      sortBy: ["Name", "SortName"],
      sortOrder: ["Ascending"],
      startIndex: 100,
      limit: 100,
    });
  });
});

describe("a folder page", () => {
  const subfolders = buildSubfoldersQuery("user-1", "folder-1");
  const songs = buildFolderSongsPageQuery("user-1", "folder-1", page);

  it("lists only what is directly in the folder", () => {
    for (const query of [subfolders, songs]) {
      expect(query).toMatchObject({ parentId: "folder-1", recursive: false });
    }
  });

  // A folder holding songs is an album to the server, one holding folders is a
  // folder: a type filter would hide one kind or the other.
  it("asks for subfolders of every type, with their path", () => {
    expect(subfolders.includeItemTypes).toBeUndefined();
    expect(subfolders.filters).toEqual(["IsFolder"]);
    expect(subfolders.fields).toEqual(["Path"]);
  });

  it("pages through the songs by name", () => {
    expect(songs).toMatchObject({
      includeItemTypes: ["Audio"],
      sortBy: ["SortName"],
      sortOrder: ["Ascending"],
      startIndex: 100,
      limit: 100,
    });
  });
});

describe("Play all and Shuffle", () => {
  const folder = { userId: "user-1", parentId: "folder-1", recursive: true };

  it("plays songs in the order the song list shows them", () => {
    const query = buildMusicQueueQuery(folder, { shuffle: false });
    expect(query.sortBy).toEqual(["SortName"]);
    expect(query.sortOrder).toEqual(["Ascending"]);
  });

  it("plays the Songs tab by title, like its list", () => {
    const query = buildMusicQueueQuery(
      { ...folder, order: SONGS_TAB_ORDER },
      { shuffle: false },
    );
    const list = buildSongsPageQuery("user-1", "folder-1", page);
    expect(query.sortBy).toEqual(["Name", "SortName"]);
    expect(query.sortBy).toEqual(list.sortBy);
    expect(query.sortOrder).toEqual(list.sortOrder);
  });

  // Reordering the first page would only ever shuffle the songs that sort first.
  it("lets the server pick a random sample when shuffling", () => {
    const query = buildMusicQueueQuery(folder, { shuffle: true });
    expect(query.sortBy).toEqual(["Random"]);
    expect(query.sortOrder).toBeUndefined();
  });

  it.each([true, false])(
    "queues only songs, capped, with subfolders %s",
    (recursive) => {
      expect(
        buildMusicQueueQuery({ ...folder, recursive }, { shuffle: false }),
      ).toMatchObject({
        parentId: "folder-1",
        recursive,
        includeItemTypes: ["Audio"],
        limit: MUSIC_PLAY_QUEUE_MAX_ITEMS,
      });
    },
  );
});
