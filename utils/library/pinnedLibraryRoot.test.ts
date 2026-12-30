import { startsOnRoot, tabBarLibraryRoot } from "./pinnedLibraryRoot";

describe("tabBarLibraryRoot", () => {
  test.each([
    ["music", "CollectionFolder", "music/[libraryId]", "libraryId"],
    ["books", "CollectionFolder", "audiobooks/[libraryId]", "libraryId"],
    ["movies", "CollectionFolder", "[libraryId]", "libraryId"],
    ["boxsets", "UserView", "collections/[collectionId]", "collectionId"],
  ] as const)(
    "a %s library opens on its own page",
    (CollectionType, Type, name, param) => {
      expect(
        tabBarLibraryRoot({ Id: "library-1", CollectionType, Type }),
      ).toEqual({ name, params: { [param]: "library-1" } });
    },
  );

  test("Live TV opens on its page, which takes no library", () => {
    expect(
      tabBarLibraryRoot({
        Id: "livetv-1",
        CollectionType: "livetv",
        Type: "UserView",
      }),
    ).toEqual({ name: "livetv", params: {} });
  });
});

describe("startsOnRoot", () => {
  const root = tabBarLibraryRoot({
    Id: "music-1",
    CollectionType: "music",
    Type: "CollectionFolder",
  });

  test("knows the library's page, whatever else its params hold", () => {
    expect(
      startsOnRoot(
        { name: root.name, params: { libraryId: "music-1", screen: "albums" } },
        root,
      ),
    ).toBe(true);
  });

  test("tells another library, another page and an empty stack apart", () => {
    expect(
      startsOnRoot({ name: root.name, params: { libraryId: "other" } }, root),
    ).toBe(false);
    expect(startsOnRoot({ name: root.name }, root)).toBe(false);
    expect(startsOnRoot({ name: "index" }, root)).toBe(false);
    expect(startsOnRoot(undefined, root)).toBe(false);
  });
});
